/**
 * make.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Fortified, Authenticated, and Schema-Validated IPC Handlers for MAKE V1.
 *
 * Guarantees:
 *  - Native Electron file selection (no arbitrary renderer-supplied file paths).
 *  - Main-process session resolution via SessionManager (no forged userRole or isSuperadmin).
 *  - Canonical 6-stage physical manufacturing pipeline enforcement.
 *  - Authoritative pricing validation and non-negative bounds.
 *  - Atomic order creation and immutable version snapshotting.
 *  - Role-protected catalog CRUD operations.
 */

import { ipcMain, BrowserWindow } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { supabase, failoverEngine, getNasStorageCandidates, getCfAccessHeaders, getNasStorageAuthHeaders } from '../../supabase';
import { isApprovedCloudflareTunnelUrl } from '../../utils/cloudflareTunnel';
import { SessionManager, UserSession } from '../../session-manager';
import { MakeOrderService } from '../../services/make/MakeOrderService';
import { MakePricingService } from '../../services/make/MakePricingService';
import { MakeProductionService } from '../../services/make/MakeProductionService';
import { MakeVersionService } from '../../services/make/MakeVersionService';
import { isAllowedNonProductionEndpoint, isLoopbackEndpoint, isNonProductionEnvironment } from '../../runtime-environment';
import { MakeCadService } from '../../services/make/MakeCadService';
import { MakeSearchService } from '../../services/make/MakeSearchService';
import {
    canViewCostPriceForSession,
    canViewSalePriceForSession,
    departmentLabelMain,
    exportOrPrintPartsWorksheetHtml,
    isSessionMainFactoryManager,
    renderMainWorksheetHtml,
    stripUnauthorizedProductFields,
    type DesktopPartDept,
} from '../../services/make/MakeProductPartsIpcHelpers';
import { isMissingOptionalProductAttributeLinkError, mergeLinkedProductAttributes } from '../../services/make/CatalogAttributeResolver';
import { DurableUploadService } from '../../services/media/DurableUploadService';
import { decryptRows, decryptObject } from '../../field-encryption';
import {
    CreateMakeOrderSchema,
    ApproveMakeOrderSchema,
    DesignerSaveSpecsAndPricingSchema,
    UpdateProductionStageSchema,
    AlterMakeOrderSchema,
    DeleteMakeOrderSchema,
    CancelMakeOrderSchema,
    DeleteOrderPdfSchema,
    DeleteItemPdfSchema,
    hasUnsupportedStorageScheme,
    CatalogProductSchema,
    CatalogSpecSchema,
    CatalogSizeSchema,
    CatalogColorSchema,
    GlobalAttributeSchema,
    normalizeGlobalAttributePayload,
    AssignProductAttributesSchema,
    SearchCatalogProductsSchema,
    RequestProductionApprovalSchema,
    DecideProductionApprovalSchema,
    RecordOrderPaymentSchema
} from '../schemas/make.schema';

function quotePostgrestFilterValue(value: unknown): string {
    const clean = String(value ?? '')
        .replace(/[\0\r\n]/g, '')
        .replace(/\\/g, '\\\\')
        .replace(/"/g, '\\"');
    return `"${clean}"`;
}

function escapeIlikeTerm(value: unknown): string {
    return String(value ?? '').replace(/[\0\r\n]/g, '').replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Normalize internal TrueNAS Tailscale/LAN storage URLs to the canonical public
 * storage origin in production so attachments uploaded from Desktop render
 * cleanly in both LE-SOFT Desktop (off-Tailscale) and the Hostinger Portal.
 */
export function toCanonicalProductionStorageUrl(url: string | null | undefined): string {
    if (!url || typeof url !== 'string') return '';
    const trimmed = url.trim();
    if (!trimmed) return '';
    if (isNonProductionEnvironment()) return trimmed;
    return trimmed
        .replace(/^http:\/\/192\.168\.\d+\.\d+:(?:8080|8081)(?=\/files\/)/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/100\.\d+\.\d+\.\d+:(?:8080|8081)(?=\/files\/)/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/localhost:(?:8080|8081)(?=\/files\/)/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/127\.0\.0\.1:(?:8080|8081)(?=\/files\/)/i, 'https://storage.lenas.me');
}

/**
 * Strict role-based visibility check for restricted technical product drawings.
 * Matrix:
 *  - Salesman: DENIED (false)
 *  - Furniture Designer: ALLOWED (true)
 *  - Factory Manager: ALLOWED (true)
 *  - Admin / Superadmin / Manager: ALLOWED (true)
 */
export function canViewTechnicalDrawingsSession(session: UserSession | null | undefined): boolean {
    if (!session) return false;
    const role = (session.role || '').toLowerCase().trim();
    if (['admin', 'superadmin', 'manager'].includes(role)) return true;
    if (['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)) return true;
    if (['factory_manager', 'factory manager', 'make_factory_manager', 'factory'].includes(role)) return true;
    return false;
}

/**
 * Checks whether a storage reference belongs to a restricted technical drawing
 * folder (catalog blueprints, catalog product drawings, item drawings).
 */
export function isRestrictedTechnicalDrawingPath(ref: string | null | undefined): boolean {
    if (!ref || typeof ref !== 'string') return false;
    const normalized = ref.toLowerCase();
    return (
        normalized.includes('/make-catalog/blueprints/') ||
        normalized.includes('/make-catalog/product-drawings/') ||
        normalized.includes('make-catalog/blueprints/') ||
        normalized.includes('make-catalog/product-drawings/') ||
        normalized.includes('/technical-drawings/') ||
        normalized.includes('technical-drawings/') ||
        /\/items\/\d+\//.test(normalized)
    );
}

/**
 * Builds canonical, non-duplicated manufacturing specifications for an order item
 * using existing order-item and linked catalog records without inventing missing values.
 */
export function buildItemManufacturingInfo(
    item: any,
    product?: any | null,
    catalogSpec?: any | null,
    catalogSize?: any | null,
    catalogColor?: any | null,
    resolvedDrawings: Array<{ path: string; name: string; url: string; isPending?: boolean; source?: string }> = [],
    canViewDrawings = false
) {
    const clean = (val: unknown): string => (typeof val === 'string' ? val.trim() : '');
    const quantityNum = Number(item?.quantity);
    const quantity = Number.isFinite(quantityNum) && quantityNum > 0 ? quantityNum : null;

    // Dimensions: prefer order-item custom/explicit dimensions, fallback to linked catalog size with units preserved.
    let dimensions = clean(item?.custom_dimensions) || clean(item?.custom_size) || clean(item?.dimensions_text) || clean(item?.size_label);
    if (!dimensions && catalogSize) {
        const fromLabel = clean(catalogSize.size_label);
        if (fromLabel) {
            dimensions = fromLabel;
        } else {
            const parts = [catalogSize.length, catalogSize.width, catalogSize.height]
                .filter((v: any) => v !== null && v !== undefined && Number(v) > 0)
                .map((v: any) => String(Number(v)));
            const unit = clean(catalogSize.unit) || 'mm';
            if (parts.length > 0) {
                dimensions = `${parts.join(' × ')} ${unit}`;
            } else if (catalogSize.diameter && Number(catalogSize.diameter) > 0) {
                dimensions = `Ø ${Number(catalogSize.diameter)} ${unit}`;
            }
        }
    }

    const colorName = clean(item?.color_name) || clean(catalogColor?.color_name) || null;
    const colorCode = clean(item?.color_code) || clean(catalogColor?.color_code) || null;

    // Quality / material / finish: merge non-duplicated existing values from item + linked spec + product description.
    const qualityParts: string[] = [];
    const pushUnique = (txt: string) => {
        const t = txt.trim();
        if (!t) return;
        const lower = t.toLowerCase();
        if (!qualityParts.some((existing) => existing.toLowerCase() === lower || existing.toLowerCase().includes(lower))) {
            qualityParts.push(t);
        }
    };
    const itemSpecName = clean(item?.spec_name) || clean(catalogSpec?.spec_name);
    const itemSpecDetails = clean(item?.spec_details) || clean(catalogSpec?.spec_details);
    const prodDesc = clean(product?.description);
    pushUnique(itemSpecName);
    pushUnique(itemSpecDetails);
    pushUnique(prodDesc);

    return {
        product_id: item?.product_id ?? product?.id ?? null,
        product_code: clean(item?.product_code) || clean(product?.product_code) || null,
        product_name: clean(item?.product_name) || clean(product?.product_name) || 'Unnamed Product',
        quantity,
        dimensions: dimensions || null,
        is_customized: Boolean(item?.is_customized || clean(item?.custom_dimensions) || clean(item?.custom_size)),
        color_name: colorName,
        color_code: colorCode,
        quality_spec: qualityParts.length > 0 ? qualityParts.join(' — ') : null,
        can_view_technical_drawings: Boolean(canViewDrawings),
        technical_drawings: canViewDrawings ? resolvedDrawings : []
    };
}

function executeMakeRead<T = any>(
    queryFn: (client: any) => Promise<{ data: T | null; error: any }>,
    queryDescription: string,
) {
    return failoverEngine.executeRead<T>(queryFn as any, queryDescription, {
        useServiceRoleForCloudFallback: true,
    });
}

export interface ValidatedDownloadUrlResult {
    isValid: boolean;
    error?: string;
    subPath?: string;
    candidates: string[];
}

/**
 * Validates whether a hostname and port correspond to an approved NAS storage endpoint.
 */
export function isApprovedNasHost(hostname: string, port?: string): boolean {
    if (!hostname || typeof hostname !== 'string') return false;
    const lowerHost = hostname.toLowerCase();
    if (isNonProductionEnvironment() && ['storage.lenas.me', '100.88.85.6', '192.168.1.14'].includes(lowerHost)) return false;

    const runtimeCandidates = typeof getNasStorageCandidates === 'function'
        ? getNasStorageCandidates()
        : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];

    const approvedHosts = new Set<string>(['storage.lenas.me', '100.88.85.6', '192.168.1.14']);
    for (const c of runtimeCandidates) {
        try {
            const u = new URL(c);
            approvedHosts.add(u.hostname.toLowerCase());
        } catch {}
    }

    if (!approvedHosts.has(lowerHost)) {
        return false;
    }

    if (port !== undefined) {
        return isApprovedNasPort(hostname, port);
    }

    return true;
}

/**
 * Validates whether a port is allowed on an approved NAS host.
 */
export function isApprovedNasPort(hostname: string, port?: string): boolean {
    const lowerHost = (hostname || '').toLowerCase();
    if (isNonProductionEnvironment() && ['storage.lenas.me', '100.88.85.6', '192.168.1.14'].includes(lowerHost)) return false;

    const runtimeCandidates = typeof getNasStorageCandidates === 'function'
        ? getNasStorageCandidates()
        : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];

    if (lowerHost === 'storage.lenas.me') {
        return !port || port === '443';
    }

    if (lowerHost === '100.88.85.6' || lowerHost === '192.168.1.14') {
        if (!port || port === '8080' || port === '8081') return true;
        for (const c of runtimeCandidates) {
            try {
                const u = new URL(c);
                const candPort = u.port || (u.protocol === 'https:' ? '443' : '80');
                if (u.hostname.toLowerCase() === lowerHost && candPort === port) return true;
            } catch {}
        }
        return false;
    }

    if (port === '8080' && isLoopbackEndpoint(`http://${lowerHost}`)) {
        return runtimeCandidates.some(candidate => {
            try {
                const url = new URL(candidate);
                return url.hostname.toLowerCase() === lowerHost
                    && url.protocol === 'http:'
                    && (url.port || '80') === '8081';
            } catch { return false; }
        });
    }

    // Explicit port rules for configured candidate hosts (reject arbitrary ports)
    const matchingCandidates = runtimeCandidates
        .map(c => { try { return new URL(c); } catch { return null; } })
        .filter((u): u is URL => u !== null && u.hostname.toLowerCase() === lowerHost);

    if (matchingCandidates.length > 0) {
        return matchingCandidates.some(cand => {
            const candPort = cand.port || (cand.protocol === 'https:' ? '443' : '80');
            const reqPort = port || (cand.protocol === 'https:' ? '443' : '80');
            return candPort === reqPort;
        });
    }

    return false;
}

/**
 * Detects directory traversal patterns in raw and percent-encoded URL or path strings.
 * Evaluates both raw and decoded representations before any URL normalization can erase traversal segments.
 */
export function hasPathTraversal(str: string): boolean {
    if (!str || typeof str !== 'string') return false;

    // Direct check for plain dot-dot traversal sequences
    if (
        str.includes('../') ||
        str.includes('..\\') ||
        str.includes('/..') ||
        str.includes('\\..') ||
        str === '..'
    ) {
        return true;
    }

    // Direct check for percent-encoded dot-dot combinations (%2e = '.')
    if (/%2e%2e|%2e\.|\.%2e|\.\.%2f|\.\.%5c|%2f\.\.|%5c\.\./i.test(str)) {
        return true;
    }

    // Check decoded representation(s) (handles single and double percent-encoding)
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

            // Check if any path segment split by / or \ is exactly '..'
            const segments = currentStr.split(/[/\\]/);
            for (const seg of segments) {
                if (seg.trim() === '..') {
                    return true;
                }
            }
        } catch {
            if (/%2e/i.test(currentStr)) {
                return true;
            }
            break;
        }
    }

    return false;
}

/**
 * Parses URL via centralized strict allowlist helper (`electron/utils/cloudflareTunnel.ts`).
 */
export { isApprovedCloudflareTunnelUrl };

/**
 * Strictly validates download URLs against approved hosts/protocols and normalizes candidates.
 */
export function validateAndNormalizeDownloadUrl(rawUrl: string): ValidatedDownloadUrlResult {
    if (!rawUrl || typeof rawUrl !== 'string') {
        return { isValid: false, error: 'URL must be a non-empty string', candidates: [] };
    }

    const trimmed = rawUrl.trim();

    // Guard against directory traversal in raw URL
    if (hasPathTraversal(trimmed)) {
        return { isValid: false, error: 'Path traversal is not permitted in URL path', candidates: [] };
    }

    const candidateBases = typeof getNasStorageCandidates === 'function'
        ? getNasStorageCandidates()
        : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];

    // 1. app-media://nas/...
    if (/^app-media:\/\/nas\//i.test(trimmed)) {
        const sub = trimmed.replace(/^app-media:\/\/nas\/?/i, '');
        const cleanSub = decodeURIComponent(sub).replace(/^\/+/, '');
        if (hasPathTraversal(cleanSub)) {
            return { isValid: false, error: 'Path traversal is not permitted in URL path', candidates: [] };
        }
        const candidates = candidateBases.map(b => `${b.replace(/\/$/, '')}/${encodeURI(cleanSub)}`);
        return { isValid: true, subPath: cleanSub, candidates };
    }

    // 2. Reject unsupported protocols
    if (!/^https?:\/\//i.test(trimmed)) {
        const proto = trimmed.split(':')[0] || 'unknown';
        return { isValid: false, error: `Unsupported protocol "${proto}:". Only HTTP, HTTPS, and app-media are permitted.`, candidates: [] };
    }

    // 3. HTTP / HTTPS URL parsing
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(trimmed);
    } catch {
        return { isValid: false, error: 'Malformed URL', candidates: [] };
    }

    if (!isApprovedNasHost(parsedUrl.hostname)) {
        return { isValid: false, error: `Host "${parsedUrl.hostname}" is not an approved NAS storage endpoint.`, candidates: [] };
    }

    if (!isApprovedNasPort(parsedUrl.hostname, parsedUrl.port)) {
        return { isValid: false, error: `Unapproved port: ${parsedUrl.port}`, candidates: [] };
    }

    const lowerHost = parsedUrl.hostname.toLowerCase();
    if (lowerHost === 'storage.lenas.me') {
        if (parsedUrl.protocol !== 'https:') {
            return { isValid: false, error: 'storage.lenas.me is only permitted over HTTPS', candidates: [] };
        }
        if (parsedUrl.port && parsedUrl.port !== '443') {
            return { isValid: false, error: `Unapproved port: ${parsedUrl.port}`, candidates: [] };
        }
    } else if (lowerHost === '100.88.85.6' || lowerHost === '192.168.1.14') {
        if (parsedUrl.protocol !== 'http:') {
            return { isValid: false, error: `Host "${parsedUrl.hostname}" is only permitted over HTTP`, candidates: [] };
        }
        if (parsedUrl.port && parsedUrl.port !== '8080' && parsedUrl.port !== '8081') {
            return { isValid: false, error: `Unapproved port: ${parsedUrl.port}`, candidates: [] };
        }
    } else {
        // Explicit protocol and port rules for other configured candidate hosts
        const matchingCandidates = candidateBases
            .map(c => { try { return new URL(c); } catch { return null; } })
            .filter((u): u is URL => u !== null && u.hostname.toLowerCase() === lowerHost);

        const effectivePort = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
        const matches = matchingCandidates.some(cand => {
            const candPort = cand.port || (cand.protocol === 'https:' ? '443' : '80');
            return cand.protocol.toLowerCase() === parsedUrl.protocol.toLowerCase() &&
                   candPort === effectivePort;
        });
        const legacyLoopbackPort = isLoopbackEndpoint(`${parsedUrl.protocol}//${parsedUrl.hostname}`)
            && parsedUrl.protocol === 'http:'
            && parsedUrl.port === '8080'
            && matchingCandidates.some(cand => cand.protocol === 'http:' && (cand.port || '80') === '8081');

        if (!matches && !legacyLoopbackPort) {
            return { isValid: false, error: `Unapproved endpoint: ${parsedUrl.protocol}//${parsedUrl.host}`, candidates: [] };
        }
    }

    // Extract subpath and guard against directory traversal
    const cleanSub = decodeURIComponent(parsedUrl.pathname).replace(/^\/+/, '');
    if (hasPathTraversal(cleanSub)) {
        return { isValid: false, error: 'Path traversal is not permitted in URL path', candidates: [] };
    }

    // Normalize: even for legacy :8080 URLs, candidates route strictly through active candidate base URLs
    const candidates = candidateBases.map(b => `${b.replace(/\/$/, '')}/${encodeURI(cleanSub)}`);

    return { isValid: true, subPath: cleanSub, candidates };
}

/**
 * Sanitizes the requested file name and guarantees it stays inside the temporary directory.
 */
export function sanitizeDownloadDestination(rawFileName: string, tempDir: string): { targetPath: string; fileName: string } {
    const input = (typeof rawFileName === 'string' && rawFileName.trim()) ? rawFileName.trim() : 'document.pdf';
    const forwardSlashed = input.replace(/\\/g, '/');
    const base = path.basename(forwardSlashed);
    // Strip illegal filename characters and control characters
    // eslint-disable-next-line no-control-regex
    const cleaned = base.replace(/[\/\\:*?"<>|\x00-\x1F\x7F]/g, '_').replace(/^\.+/, '').trim() || 'document.pdf';

    const uniqueId = `${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const finalFileName = `${uniqueId}_${cleaned}`;
    const targetPath = path.resolve(tempDir, finalFileName);

    const normalizedTemp = path.resolve(tempDir);
    if (!targetPath.startsWith(normalizedTemp + path.sep)) {
        throw new Error('Path traversal detected');
    }

    return { targetPath, fileName: finalFileName };
}

/**
 * Validates the complete redirect target URL (protocol, hostname, effective port, downgrade, traversal)
 * and safely normalizes legacy :8080 ports to :8081 without requesting port 8080 directly.
 */
export function validateAndNormalizeRedirect(redirectUrlStr: string, currentUrlStr: string): string {
    if (!redirectUrlStr || typeof redirectUrlStr !== 'string') {
        throw new Error('Redirect URL must be a non-empty string');
    }

    // Validate raw redirect target before any URL parsing or normalization
    if (hasPathTraversal(redirectUrlStr)) {
        throw new Error('Path traversal is not permitted in redirect URL');
    }

    let currentParsed: URL;
    let redirectParsed: URL;
    try {
        currentParsed = new URL(currentUrlStr);
        redirectParsed = new URL(redirectUrlStr, currentUrlStr);
    } catch {
        throw new Error('Malformed redirect URL');
    }

    // Reject unsupported protocols
    if (redirectParsed.protocol !== 'http:' && redirectParsed.protocol !== 'https:') {
        throw new Error(`Unsupported redirect protocol "${redirectParsed.protocol}". Only HTTP and HTTPS are permitted.`);
    }

    // Reject HTTPS-to-HTTP downgrade redirects
    if (currentParsed.protocol === 'https:' && redirectParsed.protocol === 'http:') {
        throw new Error('HTTPS-to-HTTP downgrade redirect is forbidden');
    }

    // Path traversal defense in resolved redirect URL
    if (
        hasPathTraversal(redirectParsed.pathname) ||
        hasPathTraversal(decodeURIComponent(redirectParsed.pathname))
    ) {
        throw new Error('Path traversal is not permitted in redirect URL');
    }

    const lowerHost = redirectParsed.hostname.toLowerCase();

    // Legacy :8080 normalization:
    // Ensure redirects cannot bypass legacy :8080 normalization.
    // Either reject those redirects or safely normalize them through approved candidates; do not request port 8080 directly.
    if (redirectParsed.port === '8080') {
        if (lowerHost === '100.88.85.6' || lowerHost === '192.168.1.14' || isLoopbackEndpoint(`${redirectParsed.protocol}//${redirectParsed.hostname}`)) {
            redirectParsed.port = '8081';
        } else {
            throw new Error(`Unapproved port 8080 on host "${redirectParsed.hostname}"`);
        }
    }

    if (isNonProductionEnvironment() && !isAllowedNonProductionEndpoint(redirectParsed.href)) {
        throw new Error('Redirect to a non-isolated endpoint was blocked');
    }

    const runtimeCandidates = typeof getNasStorageCandidates === 'function'
        ? getNasStorageCandidates()
        : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];

    const effectivePort = redirectParsed.port || (redirectParsed.protocol === 'https:' ? '443' : '80');

    // Rule 1: storage.lenas.me is permitted ONLY over HTTPS on default port or 443
    if (lowerHost === 'storage.lenas.me') {
        if (redirectParsed.protocol !== 'https:') {
            throw new Error('storage.lenas.me is only permitted over HTTPS');
        }
        if (effectivePort !== '443') {
            throw new Error(`Unapproved port "${redirectParsed.port}" for storage.lenas.me`);
        }
        return redirectParsed.href;
    }

    // Rule 2: Explicit rules for standard NAS IP endpoints
    if (lowerHost === '100.88.85.6' || lowerHost === '192.168.1.14') {
        if (redirectParsed.protocol !== 'http:') {
            const hasHttpsCandidate = runtimeCandidates.some(c => {
                try {
                    const u = new URL(c);
                    return u.hostname.toLowerCase() === lowerHost && u.protocol === 'https:';
                } catch { return false; }
            });
            if (!hasHttpsCandidate) {
                throw new Error(`Host "${lowerHost}" is only permitted over HTTP`);
            }
        }
        if (effectivePort !== '8081') {
            throw new Error(`Unapproved port "${redirectParsed.port || effectivePort}" for ${lowerHost}`);
        }
        return redirectParsed.href;
    }

    // Rule 3: Explicit protocol and port rules for every other configured candidate host
    const matchingCandidates = runtimeCandidates
        .map(c => { try { return new URL(c); } catch { return null; } })
        .filter((u): u is URL => u !== null && u.hostname.toLowerCase() === lowerHost);

    if (matchingCandidates.length === 0) {
        throw new Error(`Redirect to unapproved host "${redirectParsed.hostname}" was blocked`);
    }

    const matchesCandidate = matchingCandidates.some(cand => {
        const candEffectivePort = cand.port || (cand.protocol === 'https:' ? '443' : '80');
        return cand.protocol.toLowerCase() === redirectParsed.protocol.toLowerCase() &&
               candEffectivePort === effectivePort;
    });

    if (!matchesCandidate) {
        throw new Error(`Unapproved endpoint (protocol/port) "${redirectParsed.protocol}//${redirectParsed.host}" for candidate host "${redirectParsed.hostname}"`);
    }

    return redirectParsed.href;
}

/**
 * Reads the response body buffer while keeping the download timeout signal actively enforced.
 */
export async function readResponseBodyWithSignal(
    res: Response,
    signal: AbortSignal,
    timeoutMs: number
): Promise<ArrayBuffer> {
    if (signal.aborted) {
        throw new Error(`Download timed out after ${timeoutMs}ms`);
    }

    return new Promise<ArrayBuffer>((resolve, reject) => {
        let settled = false;

        const onAbort = () => {
            if (settled) return;
            settled = true;
            reject(new Error(`Download timed out after ${timeoutMs}ms`));
        };

        signal.addEventListener('abort', onAbort, { once: true });

        res.arrayBuffer().then(
            (buf) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                resolve(buf);
            },
            (err) => {
                if (settled) return;
                settled = true;
                signal.removeEventListener('abort', onAbort);
                reject(err);
            }
        );
    });
}

/**
 * Downloads a file from NAS storage candidates with Cloudflare Access headers,
 * redirect policy validation, active body streaming timeout, and partial file cleanup.
 */
export async function downloadPdfFromNas(
    url: string,
    fileName: string,
    tempDir: string,
    timeoutMs: number = 6000
): Promise<{ success: boolean; path?: string; error?: string }> {
    let targetPath: string;
    try {
        const dest = sanitizeDownloadDestination(fileName, tempDir);
        targetPath = dest.targetPath;
    } catch (err: any) {
        return { success: false, error: err.message || 'Invalid filename' };
    }

    // Reject unmigrated direct .supabase.co URLs while resolving object keys (make-order-files/...) via TrueNAS storage
    const canonicalSupabase = extractCanonicalSupabaseKey(url);
    const isObjectKeyRef = url.startsWith('make-order-files/') || url.startsWith('supabase://') || !!canonicalSupabase;
    if (url.includes('.supabase.co/')) {
        return { success: false, error: 'Legacy Supabase cloud URL is no longer accessible; use the migrated TrueNAS attachment.' };
    }
    if (isObjectKeyRef && canonicalSupabase) {
        const resolved = await resolveAttachmentUrl(canonicalSupabase.objectPath);
        if (!resolved.url) {
            return { success: false, error: 'Could not resolve attachment path on TrueNAS storage.' };
        }
        url = resolved.url;
    }

    const validation = validateAndNormalizeDownloadUrl(url);
    if (!validation.isValid) {
        return { success: false, error: validation.error || 'Invalid download URL' };
    }

    const { candidates } = validation;
    const cfHeaders = typeof getCfAccessHeaders === 'function' ? getCfAccessHeaders() : {};
    const nasAuthHeaders = typeof getNasStorageAuthHeaders === 'function' ? getNasStorageAuthHeaders() : {};

    let lastError = 'No candidates available';

    const cleanupTemp = () => {
        try {
            if (fs.existsSync(targetPath)) {
                fs.unlinkSync(targetPath);
            }
        } catch {}
    };

    const electron = await import('electron').catch(() => null);
    const fetchFn: typeof fetch = (electron as any)?.net?.fetch || globalThis.fetch;

    for (const candidateUrl of candidates) {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => {
            controller.abort(new Error(`Download timed out after ${timeoutMs}ms`));
        }, timeoutMs);

        try {
            let currentUrl = candidateUrl;
            let redirectCount = 0;
            const maxRedirects = 3;
            let res: Response | null = null;

            while (redirectCount <= maxRedirects) {
                // Attach Cloudflare Access headers strictly to the exact approved storage.lenas.me HTTPS endpoint,
                // and attach workstation NAS bearer auth for approved NAS storage endpoints.
                // Never attached to lookalike hostnames, unapproved ports, or unapproved external endpoints.
                const isExactTunnel = isApprovedCloudflareTunnelUrl(currentUrl);
                const headers: Record<string, string> = {
                    ...nasAuthHeaders,
                    ...(isExactTunnel ? cfHeaders : {})
                };

                res = await fetchFn(currentUrl, {
                    headers,
                    signal: controller.signal,
                    redirect: 'manual'
                });

                if (res.status >= 300 && res.status < 400 && res.headers.has('location')) {
                    const rawLocation = res.headers.get('location')!;

                    // Validate raw Location header before URL normalization can erase traversal segments
                    if (hasPathTraversal(rawLocation)) {
                        throw new Error('Path traversal is not permitted in redirect URL');
                    }

                    let resolvedRedirect: string;
                    try {
                        resolvedRedirect = new URL(rawLocation, currentUrl).href;
                    } catch {
                        throw new Error('Malformed redirect URL');
                    }

                    // Strictly validate and normalize redirect target
                    const normalizedRedirect = validateAndNormalizeRedirect(resolvedRedirect, currentUrl);

                    currentUrl = normalizedRedirect;
                    redirectCount++;
                    continue;
                }

                break;
            }

            if (!res || !res.ok || res.status !== 200) {
                lastError = `Candidate ${currentUrl} returned HTTP ${res?.status || 'no response'}`;
                continue;
            }

            // Keep download timeout active while reading response body
            const arrayBuf = await readResponseBodyWithSignal(res, controller.signal, timeoutMs);
            if (!arrayBuf || arrayBuf.byteLength === 0) {
                throw new Error('Downloaded file is empty (0 bytes)');
            }

            await fs.promises.writeFile(targetPath, Buffer.from(arrayBuf));

            const stat = await fs.promises.stat(targetPath);
            if (stat.size === 0) {
                throw new Error('Written file is empty');
            }

            return { success: true, path: targetPath };
        } catch (err: any) {
            cleanupTemp();
            if (err.message && (
                err.message.includes('Redirect to unapproved host') ||
                err.message.includes('downgrade redirect is forbidden') ||
                err.message.includes('only permitted over HTTPS') ||
                err.message.includes('Unapproved port') ||
                err.message.includes('Unapproved endpoint') ||
                err.message.includes('Path traversal')
            )) {
                return { success: false, error: err.message };
            }
            if (err.name === 'AbortError' || controller.signal.aborted || (err.message && err.message.includes('timed out'))) {
                lastError = `Download timed out after ${timeoutMs}ms`;
            } else {
                lastError = err.message || 'Fetch failed';
            }
        } finally {
            clearTimeout(timeoutId);
        }
    }

    cleanupTemp();
    return { success: false, error: `Failed to download file from NAS: ${lastError}` };
}

/**
 * Validates whether a raw URL string is an authorized, exact TrueNAS endpoint.
 * Enforces exact hostnames and approved ports, preventing lookalike domain prefix bypasses.
 */
export function isTrustedNasUrl(rawUrl: string): boolean {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        if (hasPathTraversal(parsed.pathname) || hasPathTraversal(decodeURIComponent(parsed.pathname))) return false;

        const lowerHost = parsed.hostname.toLowerCase();
        if (lowerHost === 'storage.lenas.me') {
            const port = parsed.port || '443';
            return parsed.protocol === 'https:' && port === '443';
        }
        if (lowerHost === '100.88.85.6' || lowerHost === '192.168.1.14') {
            const port = parsed.port || '80';
            return parsed.protocol === 'http:' && (port === '8080' || port === '8081' || port === '80');
        }
        return isApprovedNasHost(parsed.hostname, parsed.port);
    } catch {
        return false;
    }
}

/**
 * Extracts and canonicalizes the storage path within 'make-order-files' bucket.
 * Guarantees no directory traversal or null bytes, and strips query parameters.
 */
export function extractCanonicalSupabaseKey(ref: string): { fullKey: string; objectPath: string } | null {
    if (!ref || typeof ref !== 'string') return null;
    const trimmed = ref.trim();
    if (!trimmed) return null;
    if (trimmed.includes('..') || trimmed.includes('\0') || trimmed.includes('%00')) return null;

    let subPath = '';
    if (trimmed.includes('/storage/v1/object/sign/make-order-files/')) {
        subPath = decodeURIComponent(trimmed.split('/storage/v1/object/sign/make-order-files/')[1] || '').split('?')[0];
    } else if (trimmed.includes('/storage/v1/object/public/make-order-files/')) {
        subPath = decodeURIComponent(trimmed.split('/storage/v1/object/public/make-order-files/')[1] || '').split('?')[0];
    } else if (trimmed.startsWith('supabase://make-order-files/')) {
        subPath = trimmed.replace(/^supabase:\/\/make-order-files\//, '').split('?')[0];
    } else if (trimmed.startsWith('make-order-files/')) {
        subPath = trimmed.replace(/^make-order-files\//, '').split('?')[0];
    } else if (trimmed.startsWith('/make-order-files/')) {
        subPath = trimmed.replace(/^\/make-order-files\//, '').split('?')[0];
    } else if (!trimmed.includes('://') && !/^[a-zA-Z]:[\\/]/.test(trimmed)) {
        subPath = trimmed.split('?')[0];
    } else {
        return null;
    }

    subPath = subPath.replace(/^\/+/, '').trim();
    if (!subPath || subPath.includes('..') || subPath.includes('\0')) return null;

    return {
        fullKey: `make-order-files/${subPath}`,
        objectPath: subPath
    };
}

/**
 * Resolves a durable attachment reference (TrueNAS URL, Supabase private object key, or local pending file)
 * into a safe, authorized access URL for viewing/downloading.
 *
 * Rules:
 *  - Do NOT guess unconfirmed URLs.
 *  - Do NOT return file:// as a successful remote attachment.
 *  - Private bucket objects in 'make-order-files' are resolved on-demand via short-lived signed URLs (never persisted).
 *  - TrueNAS confirmed URLs (storage.lenas.me or 100.88.85.6) are verified via exact hostname and port matching.
 *  - Legacy unauthenticated public URLs to private buckets are recognized and resolved via signed URLs.
 */
export async function resolveAttachmentUrl(p: string): Promise<{ path: string; name: string; url: string; isPending?: boolean }> {
    if (!p || typeof p !== 'string') return { path: '', name: 'attachment', url: '' };

    const name = p.split('/').pop()?.replace(/^\d+_/, '')?.split('?')[0] || 'document';

    // 1. Staged local / pending upload
    if (p.startsWith('file://') || /^[a-zA-Z]:[\\/]/.test(p)) {
        return { path: p, name, url: '', isPending: true };
    }

    // 2. Confirmed TrueNAS Remote URL (exact hostname & port check, not string prefix)
    if (isTrustedNasUrl(p)) {
        return { path: p, name, url: p, isPending: false };
    }

    // 3. Migrated attachment object key in TrueNAS encrypted storage ('make-order-files/...' or subfolder path)
    const canonical = extractCanonicalSupabaseKey(p);
    const hasExplicitStorageScope =
        p.includes('make-order-files/') ||
        p.includes('/storage/v1/object/') ||
        p.startsWith('supabase://') ||
        (canonical !== null && canonical.objectPath.includes('/'));
    if (canonical && hasExplicitStorageScope) {
        const storagePath = canonical.objectPath.replace(/^\/+/, '');
        return { path: p, name, url: `app-media://nas/make-order-files/${storagePath}`, isPending: false };
    }

    // 4. Other approved HTTP/HTTPS URLs (external or candidate hosts)
    if (isTrustedNasUrl(p)) {
        return { path: p, name, url: p, isPending: false };
    }

    // 5. If missing or unresolvable, NEVER return a guessed URL; mark pending if it resembles a durable key or upload reference
    const isPending = p.includes('upl_') || p.includes('make-order-files/');
    return { path: p, name, url: '', isPending: isPending || undefined };
}

/**
 * Verifies if the session user has permissions to modify MAKE orders or their attachments.
 *
 * Rules:
 *  - Superadmin, Admin, and Manager have global modification authority.
 *  - Furniture Designers have modification authority over orders not yet in or past production.
 *  - Users with explicit permissions ('make_edit', 'write_make', 'make_admin', 'delete_make_order',
 *    'make_delete', 'alter_make_order', 'manage_orders') have modification authority.
 *  - Read-only users, operators, guests, auditors, and unauthenticated sessions are strictly rejected.
 *  - If an authoritative order record is provided and has reached or passed production ('Production On Going', etc.),
 *    only Administrators retain modification rights.
 */
export function canModifyMakeOrder(
    session: UserSession | null | undefined,
    order?: { status?: string | null } | null
): boolean {
    if (!session) return false;
    const role = (session.role || '').toLowerCase().trim();
    const isAdmin = role === 'admin' || role === 'superadmin' || role === 'manager';
    const isDesigner = (
        role === 'furniture_designer' ||
        role === 'furniture designer' ||
        role === 'designer' ||
        role === 'make_designer'
    );
    const permissions = session.permissions || {};
    // A configured deny in User Groups takes precedence over role defaults. Keep
    // administrator authority and the production-stage lock as hard safeguards.
    const modifyKeys = ['alter_make', 'make_edit', 'write_make', 'make_admin', 'delete_make_order', 'make_delete', 'alter_make_order', 'manage_orders'];
    const explicitModify = modifyKeys.find((key) => Object.prototype.hasOwnProperty.call(permissions, key));
    if (!isAdmin && explicitModify && permissions[explicitModify] === false) return false;
    const hasModifyPerm = !!(
        session.permissions && (
            session.permissions['alter_make'] ||
            session.permissions['make_edit'] ||
            session.permissions['write_make'] ||
            session.permissions['make_admin'] ||
            session.permissions['delete_make_order'] ||
            session.permissions['make_delete'] ||
            session.permissions['alter_make_order'] ||
            session.permissions['manage_orders']
        )
    );

    if (!isAdmin && !isDesigner && !hasModifyPerm) {
        return false;
    }

    // If an authoritative order record is provided, check stage boundaries
    if (order && order.status) {
        const postProductionStages = [
            'production on going',
            'production',
            'finishing',
            'packaging',
            'ready to ship',
            'delivered',
            'welding',
            'painting',
            'ready for dispatch'
        ];
        const statusNorm = order.status.trim().toLowerCase();
        if (postProductionStages.includes(statusNorm) && !isAdmin) {
            return false;
        }
    }

    return true;
}

/**
 * Strictly verifies whether an attachment reference is an approved storage reference.
 * Rejects illegal schemes (javascript:, file:, data:, etc.), traversal paths,
 * null bytes, and untrusted HTTP/HTTPS endpoints.
 */
export function isAllowedAttachmentReference(ref: string): boolean {
    if (!ref || typeof ref !== 'string') return false;
    const trimmed = ref.trim();
    if (trimmed.length === 0) return false;
    if (hasPathTraversal(trimmed) || trimmed.includes('\0') || trimmed.includes('%00')) return false;
    if (hasUnsupportedStorageScheme(trimmed)) return false;

    if (/^https?:\/\//i.test(trimmed)) {
        if (isTrustedNasUrl(trimmed)) return true;
        if (extractCanonicalSupabaseKey(trimmed) !== null) return true;
        return false;
    }

    if (/^app-media:\/\/nas\//i.test(trimmed)) return true;

    // Relative storage key or filename without dangerous schemes or Windows drive prefixes
    if (!trimmed.includes('://') && !/^[a-zA-Z]:[\\/]/.test(trimmed)) {
        return true;
    }

    return false;
}

/**
 * Checks if a stored attachment reference matches the requested deletion target.
 * Supports exact string equality, canonical Supabase object key equivalence,
 * and TrueNAS URL subpath equivalence.
 */
export function isMatchingAttachment(recordedRef: string, requestedRef: string): boolean {
    if (!recordedRef || !requestedRef) return false;
    const recTrim = recordedRef.trim();
    const reqTrim = requestedRef.trim();
    if (recTrim === reqTrim) return true;

    // Supabase canonical key comparison
    const canRec = extractCanonicalSupabaseKey(recTrim);
    const canReq = extractCanonicalSupabaseKey(reqTrim);
    if (canRec && canReq && canRec.objectPath === canReq.objectPath) {
        return true;
    }

    // NAS subpath comparison
    if (isTrustedNasUrl(recTrim) && isTrustedNasUrl(reqTrim)) {
        try {
            const u1 = new URL(recTrim);
            const u2 = new URL(reqTrim);
            const p1 = decodeURIComponent(u1.pathname).replace(/^\/+/, '');
            const p2 = decodeURIComponent(u2.pathname).replace(/^\/+/, '');
            if (p1 === p2) return true;
        } catch {}
    }

    return false;
}

export function registerMakeHandlers(): void {
    /**
     * Resolves the active authenticated session strictly from the Electron Main Process.
     * Throws an error if no active session is present.
     */
    function requireSession(): UserSession {
        const session = SessionManager.getSession();
        if (!session) {
            throw new Error('Unauthorized: Authentication required');
        }
        return session;
    }

    /**
     * Verifies if the session user has permissions to modify the product catalog.
     * Furniture Designer and Admin groups are authorized.
     * Salesperson / Sales group is strictly denied.
     */
    function permissionOverride(session: UserSession, key: string): boolean | undefined {
        const permissions = session.permissions;
        if (!permissions || !Object.prototype.hasOwnProperty.call(permissions, key)) return undefined;
        return !!permissions[key];
    }

    function canManageCatalog(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        // Salespersons and Factory Managers are strictly forbidden from creating or managing products
        if (role === 'salesperson' || role === 'salesman' || role === 'sales') return false;
        if (role === 'factory_manager' || role === 'factory manager' || role === 'factory') return false;
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        const explicit = permissionOverride(session, 'write_make_catalog');
        if (explicit !== undefined) return explicit;
        if (
            role === 'furniture_designer' ||
            role === 'furniture designer' ||
            role === 'designer' ||
            role === 'make_designer'
        ) return true;
        return !!(
            session.permissions && (
                session.permissions['manage_catalog'] ||
                session.permissions['make_admin'] ||
                session.permissions['catalog_manage'] ||
                session.permissions['write_make_catalog'] ||
                session.permissions['create_product_from_place_order']
            )
        );
    }

    function canCreateCostingRequest(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'create_make_costing_request');
        if (explicit !== undefined) return explicit;
        return ['salesperson', 'salesman', 'sales', 'furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role) ||
            !!(session.permissions?.read_make || session.permissions?.write_make);
    }

    function canReadCostingRequests(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'read_make_costing_requests');
        if (explicit !== undefined) return explicit;
        return canCreateCostingRequest(session) || canManageCatalog(session) || isFactoryRole(session);
    }

    function canPriceCostingRequest(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'price_make_costing_request');
        return explicit !== undefined ? explicit : canManageCatalog(session);
    }

    function canDeleteCostingRequest(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'delete_make_costing_request');
        return explicit !== undefined ? explicit : canManageCatalog(session);
    }

    /**
     * Verifies if the session user has permissions to manage global product attributes
     * (Categories, Specs, Sizes, Colors).
     * Superadmin, Admin, and Manager retain access.
     * Furniture Designer and other roles require explicit 'manage_global_product_attributes' permission.
     * Does NOT infer from write_make_catalog, manage_catalog, or product creation permissions.
     */
    function canManageGlobalProductAttributes(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        const explicit = permissionOverride(session, 'manage_global_product_attributes');
        if (explicit !== undefined) return explicit;
        return ['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role);
    }

    /**
     * Verifies if the session user has permissions to view product blueprint files.
     */
    function canViewBlueprintSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        if (session.permissions && session.permissions['view_product_blueprint'] !== undefined) {
            return !!session.permissions['view_product_blueprint'];
        }
        if (isFactoryRole(session)) return true;
        if (
            role === 'furniture_designer' ||
            role === 'furniture designer' ||
            role === 'designer' ||
            role === 'make_designer'
        ) return true;
        return false;
    }

    /** Product drawings are customer-facing; factory-only roles must not receive the URL. */
    function canViewProductDrawingSession(session: UserSession): boolean {
        if (isFactoryRole(session)) return false;
        if (session.permissions?.view_product_drawing !== undefined) return !!session.permissions.view_product_drawing;
        return canManageCatalog(session) || isCostingRequester(session);
    }

    /**
     * Verifies if the session user has permissions to view cost prices of products.
     * BUG-D1 Fix: Delegates to authoritative session policy (denies Salesman/Salesperson & Departmental Managers).
     */
    function canViewCostPriceSession(session: UserSession): boolean {
        return canViewCostPriceForSession(session);
    }

    /**
     * Verifies if the session user has permissions to view sale prices of products.
     */
    function canViewSalePriceSession(session: UserSession): boolean {
        return canViewSalePriceForSession(session);
    }

    function canRecordMakePayment(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'make_record_payment') ?? permissionOverride(session, 'record_make_order_payment');
        if (explicit !== undefined) return explicit;
        if (['admin', 'superadmin', 'manager', 'salesperson', 'salesman', 'sales', 'furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)) return true;
        return false;
    }

    /**
     * Verifies if the session user has permissions to view product maximum discount limits.
     */
    function canViewMaxDiscountSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        if (session.permissions && session.permissions['view_product_max_discount'] !== undefined) {
            return !!session.permissions['view_product_max_discount'];
        }
        if (role === 'factory_manager' || role === 'factory manager' || role === 'factory') {
            return !!(session.permissions && session.permissions['view_product_max_discount']);
        }
        return true;
    }

    /**
     * Verifies if the session user has permissions to edit/set product cost prices.
     * Strictly Superadmin, Admin, and Furniture Designer.
     * Factory Manager and Salespersons cannot set or edit cost prices.
     */
    function canEditCostPriceSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        if (['salesperson', 'salesman', 'sales', 'factory_manager', 'factory manager', 'factory'].includes(role)) return false;
        const explicit = permissionOverride(session, 'set_make_cost_price');
        if (explicit !== undefined) return explicit;
        if (
            role === 'furniture_designer' ||
            role === 'furniture designer' ||
            role === 'designer' ||
            role === 'make_designer'
        ) return true;
        return !!(session.permissions && session.permissions['set_make_cost_price']);
    }

    function canEditSalePriceSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        if (['salesperson', 'salesman', 'sales', 'factory_manager', 'factory manager', 'factory'].includes(role)) return false;
        const explicit = permissionOverride(session, 'set_make_sale_price');
        if (explicit !== undefined) return explicit;
        return ['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role);
    }

    /**
     * Verifies if the session user has permissions to approve MAKE orders.
     */
    function canApproveOrder(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        const explicit = permissionOverride(session, 'approve_make_order') ?? permissionOverride(session, 'make_approve') ?? permissionOverride(session, 'sales_approve');
        if (explicit !== undefined) return explicit;
        return canPlaceMakeOrder(session);
    }

    function canPlaceMakeOrder(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        if (['admin', 'superadmin', 'manager'].includes(role)) return true;
        const explicit = permissionOverride(session, 'write_make');
        if (explicit !== undefined) return explicit;
        if (permissionOverride(session, 'place_order_from_costing_request') === true) return true;
        return ['salesperson', 'salesman', 'sales', 'furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role);
    }

    /** Synchronize product attributes through the normalized link tables. New
     * links are written before stale ones are removed, so a failed insert never
     * leaves a previously complete product with its attributes detached. */
    async function syncProductAttributeLinks(productId: number, groups: {
        categoryIds?: number[];
        specIds?: number[];
        sizeIds?: number[];
        colorIds?: number[];
    }): Promise<void> {
        const relations = [
            groups.categoryIds !== undefined && { table: 'make_product_category_links', attribute: 'category_id', values: groups.categoryIds },
            groups.specIds !== undefined && { table: 'make_product_specification_links', attribute: 'spec_id', values: groups.specIds },
            groups.sizeIds !== undefined && { table: 'make_product_size_links', attribute: 'size_id', values: groups.sizeIds },
            groups.colorIds !== undefined && { table: 'make_product_color_links', attribute: 'color_id', values: groups.colorIds }
        ].filter(Boolean) as Array<{ table: string; attribute: string; values: number[] }>;

        await Promise.all(relations.map(async ({ table, attribute, values }) => {
            const wanted = [...new Set(values.map(Number).filter(value => Number.isInteger(value) && value > 0))];
            const { data: existing, error: readError } = await failoverEngine.getActiveClient()
                .from(table).select(`id,${attribute}`).eq('product_id', productId);
            if (readError) throw readError;

            if (wanted.length) {
                const rows = wanted.map(value => ({ product_id: productId, [attribute]: value }));
                const upsert = await failoverEngine.executeWrite(
                    async client => await client.from(table).upsert(rows, { onConflict: `product_id,${attribute}` }).select(),
                    { table, operation: 'upsert', data: rows },
                    `sync-${table}`
                );
                if (upsert.error) throw upsert.error;
            }

            const wantedSet = new Set(wanted.map(String));
            const staleIds = (existing || [])
                .filter((link: any) => !wantedSet.has(String(link[attribute])))
                .map((link: any) => Number(link.id))
                .filter(Number.isFinite);
            if (staleIds.length) {
                const deletion = await failoverEngine.executeWrite(
                    async client => await client.from(table).delete().in('id', staleIds),
                    { table, operation: 'delete', primaryKey: { name: 'id', value: staleIds } },
                    `remove-stale-${table}`
                );
                if (deletion.error) throw deletion.error;
            }
        }));
    }

    /**
     * Verifies if the session user has permissions to override pricing on loss-making orders.
     */
    function canOverridePricing(session: UserSession): boolean {
        const role = session.role.toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        return !!(session.permissions['make_pricing_override'] || session.permissions['pricing_override']);
    }

    /**
     * Verifies if the session user has permissions to advance factory production stages.
     */
    function canAdvanceProduction(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        const explicit = permissionOverride(session, 'update_make_production_stage') ?? permissionOverride(session, 'make_production') ?? permissionOverride(session, 'factory_manage');
        if (explicit !== undefined) return explicit;
        if (role === 'factory_manager' || role === 'operator' || role === 'production') return true;
        return !!(session.permissions['make_production'] || session.permissions['factory_manage']);
    }

    function isAuditorSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        return role === 'auditor' || role === 'make_auditor' || role === 'viewer';
    }

    function isSalespersonSession(session: UserSession): boolean {
        const role = (session.role || '').toLowerCase().trim();
        return role === 'salesperson' || role === 'salesman' || role === 'sales';
    }

    /**
     * Enforces MAKE view permission and salesperson order ownership (salespersons can only
     * read or act on their own assigned orders). Read-only auditors can view but never mutate.
     */
    async function assertOrderAccess(
        orderId: number | string,
        session: UserSession,
        options: { requireWrite?: boolean } = {}
    ): Promise<{ id: number; salesman_id?: number | null; status?: string | null }> {
        if (!canViewMakeOrders(session)) {
            throw new Error('Forbidden: Session lacks MAKE permissions');
        }
        if (options.requireWrite && isAuditorSession(session)) {
            throw new Error('Forbidden: Read-only users cannot modify MAKE orders.');
        }
        const numericId = Number(orderId);
        if (!Number.isFinite(numericId) || numericId <= 0) {
            throw new Error('Invalid order ID');
        }
        if (isSalespersonSession(session)) {
            const { data: ownedOrder, error: ownerErr } = await supabase
                .from('make_orders')
                .select('id, salesman_id, status')
                .eq('id', numericId)
                .maybeSingle();
            if (ownerErr) {
                throw new Error(`Failed to verify order access: ${ownerErr.message}`);
            }
            if (!ownedOrder || Number(ownedOrder.salesman_id) !== Number(session.userId)) {
                throw new Error('Forbidden: Salespersons can only access their own orders.');
            }
            return ownedOrder;
        }
        return { id: numericId };
    }

    /**
     * Verifies if the session user has permissions to view MAKE orders and attachments.
     */
    function canViewMakeOrders(session: UserSession): boolean {
        if (!session) return false;
        const role = (session.role || '').toLowerCase();
        if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
        if (
            role === 'furniture_designer' || role === 'furniture designer' || role === 'designer' || role === 'make_designer' ||
            role === 'salesperson' || role === 'salesman' || role === 'sales' ||
            role === 'factory_manager' || role === 'factory manager' || role === 'factory' ||
            role === 'operator' || role === 'production' ||
            role === 'auditor' || role === 'make_auditor'
        ) return true;
        return !!(
            session.permissions && (
                session.permissions['make_view'] ||
                session.permissions['make_read'] ||
                session.permissions['read_make'] ||
                session.permissions['make_create'] ||
                session.permissions['make_orders'] ||
                session.permissions['make_admin'] ||
                session.permissions['make_production'] ||
                session.permissions['view_orders'] ||
                session.permissions['read_orders']
            )
        );
    }

    /**
     * Verifies that a given attachment reference or storage key belongs to an
     * order or item the current session is authorized to access.
     * Fails closed for unauthorized, malformed, or unassociated references.
     * Guarantees that parsed upload IDs cannot bypass path authorization,
     * unassociated buffered uploads cannot be signed, and NAS URLs require exact hostnames.
     */
    async function isAuthorizedAttachment(rawRef: string, session: UserSession): Promise<{
        authorized: boolean;
        canonicalKey?: string;
        isNas?: boolean;
        isLocalPending?: boolean;
        error?: string;
    }> {
        if (!session || !canViewMakeOrders(session)) {
            return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
        }
        if (!rawRef || typeof rawRef !== 'string' || !rawRef.trim()) {
            return { authorized: false, error: 'Empty or invalid attachment reference' };
        }
        // Reject path traversal, control chars, null bytes
        if (hasPathTraversal(rawRef) || rawRef.includes('\0') || rawRef.includes('%00')) {
            return { authorized: false, error: 'Path traversal or illegal characters detected' };
        }

        const canAccessOrderRow = async (orderRow: any, isInvoiceRef = false): Promise<boolean> => {
            if (!orderRow || !orderRow.id) return false;
            if (isFactoryRole(session)) {
                if (isInvoiceRef) return false;
                if (orderRow.approval_status && orderRow.approval_status !== 'sales_approved') return false;
                if (Number(orderRow.amount_due || 0) > 0 && orderRow.admin_approval_status !== 'approved') return false;
            }
            if (isSalespersonSession(session)) {
                return Number(orderRow.salesman_id) === Number(session.userId);
            }
            return true;
        };

        const resolveAndAuthorizeOrderId = async (orderId: number | string | null | undefined, isInvoiceRef = false): Promise<boolean> => {
            const numericId = Number(orderId);
            if (!Number.isFinite(numericId) || numericId <= 0) return false;
            if (!isSalespersonSession(session) && !isFactoryRole(session)) return true;
            const { data: orderRow } = await supabase
                .from('make_orders')
                .select('id, salesman_id, approval_status, admin_approval_status, amount_due')
                .eq('id', numericId)
                .maybeSingle();
            return canAccessOrderRow(orderRow, isInvoiceRef);
        };

        const allowTechnicalDrawings = canViewTechnicalDrawingsSession(session);
        if (!allowTechnicalDrawings && isRestrictedTechnicalDrawingPath(rawRef)) {
            return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
        }

        const uploadService = DurableUploadService.getInstance();
        const db = (uploadService as any).db;

        // 1. Confirmed TrueNAS Remote URLs (Exact hostname & port check)
        if (isTrustedNasUrl(rawRef)) {
            if (db) {
                try {
                    const row = db.prepare(`
                        SELECT id, entity_type, entity_id, status, field_name FROM durable_uploads
                        WHERE remote_url_nas = ?
                    `).get(rawRef) as any;
                    if (row && (row.entity_type === 'make_orders' || row.entity_type === 'make_order_items') && row.entity_id) {
                        if (row.entity_type === 'make_orders') {
                            const { data: order } = await supabase.from('make_orders')
                                .select('id, salesman_id, approval_status, admin_approval_status, amount_due, pdf_urls, invoice_attachment_urls, current_stage_photo')
                                .eq('id', row.entity_id)
                                .maybeSingle();
                            if (order) {
                                const pdfs = Array.isArray(order.pdf_urls) ? order.pdf_urls : [];
                                const invs = Array.isArray(order.invoice_attachment_urls) ? order.invoice_attachment_urls : [];
                                const inPdfs = pdfs.some((p: string) => isMatchingAttachment(p, rawRef));
                                const inInvs = invs.some((p: string) => isMatchingAttachment(p, rawRef));
                                const inStage = order.current_stage_photo ? isMatchingAttachment(order.current_stage_photo, rawRef) : false;
                                if (!allowTechnicalDrawings && inPdfs && !inInvs) {
                                    return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                                }
                                if ((inPdfs || inInvs || (inStage && allowTechnicalDrawings)) && await canAccessOrderRow(order, inInvs && !inPdfs && !inStage)) {
                                    return { authorized: true, canonicalKey: rawRef, isNas: true };
                                }
                            }
                        } else if (row.entity_type === 'make_order_items') {
                            if (!allowTechnicalDrawings) {
                                return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                            }
                            const { data: item } = await supabase.from('make_order_items')
                                .select('id, order_id, technical_drawing_url, pdf_urls')
                                .eq('id', row.entity_id)
                                .maybeSingle();
                            if (item) {
                                const pdfs = Array.isArray(item.pdf_urls) ? item.pdf_urls : [];
                                if ((isMatchingAttachment(item.technical_drawing_url || '', rawRef) || pdfs.some((p: string) => isMatchingAttachment(p, rawRef))) && await resolveAndAuthorizeOrderId(item.order_id, false)) {
                                    return { authorized: true, canonicalKey: rawRef, isNas: true };
                                }
                            }
                        }
                    }
                } catch {}
            }

            try {
                let q = supabase.from('make_orders')
                    .select('id, salesman_id, approval_status, admin_approval_status, amount_due, pdf_urls, invoice_attachment_urls, current_stage_photo')
                    .order('id', { ascending: false })
                    .limit(500);
                if (isSalespersonSession(session)) {
                    q = q.eq('salesman_id', Number(session.userId));
                }
                const { data: matchedOrders } = await q;
                if (Array.isArray(matchedOrders)) {
                    for (const o of matchedOrders) {
                        const pdfs = Array.isArray(o.pdf_urls) ? o.pdf_urls : [];
                        const invs = Array.isArray(o.invoice_attachment_urls) ? o.invoice_attachment_urls : [];
                        const inPdfs = pdfs.some((p: string) => isMatchingAttachment(p, rawRef));
                        const inInvs = invs.some((p: string) => isMatchingAttachment(p, rawRef));
                        const inStage = o.current_stage_photo ? isMatchingAttachment(o.current_stage_photo, rawRef) : false;
                        if (!allowTechnicalDrawings && inPdfs && !inInvs) {
                            return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                        }
                        if ((inPdfs || inInvs || (inStage && allowTechnicalDrawings)) && await canAccessOrderRow(o, inInvs && !inPdfs && !inStage)) {
                            return { authorized: true, canonicalKey: rawRef, isNas: true };
                        }
                    }
                }
            } catch {}

            try {
                const { data: matchedItems } = await supabase.from('make_order_items')
                    .select('id, order_id, technical_drawing_url, pdf_urls')
                    .order('id', { ascending: false })
                    .limit(500);
                if (Array.isArray(matchedItems)) {
                    for (const it of matchedItems) {
                        const pdfs = Array.isArray(it.pdf_urls) ? it.pdf_urls : [];
                        const matchedItemDrawing = isMatchingAttachment(it.technical_drawing_url || '', rawRef) || pdfs.some((p: string) => isMatchingAttachment(p, rawRef));
                        if (matchedItemDrawing) {
                            if (!allowTechnicalDrawings) {
                                return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                            }
                            if (await resolveAndAuthorizeOrderId(it.order_id, false)) {
                                return { authorized: true, canonicalKey: rawRef, isNas: true };
                            }
                        }
                    }
                }
            } catch {}

            // Check stage history photos and linked catalog product technical drawings for authorized roles
            if (allowTechnicalDrawings) {
                try {
                    const { data: matchedUpdates } = await supabase.from('make_order_updates')
                        .select('id, order_id, photo_url, photo_urls')
                        .order('id', { ascending: false })
                        .limit(500);
                    if (Array.isArray(matchedUpdates)) {
                        for (const u of matchedUpdates) {
                            const photos = [u.photo_url, ...(Array.isArray(u.photo_urls) ? u.photo_urls : [])].filter(Boolean);
                            if (photos.some((p: string) => isMatchingAttachment(p, rawRef)) && await resolveAndAuthorizeOrderId(u.order_id, false)) {
                                return { authorized: true, canonicalKey: rawRef, isNas: true };
                            }
                        }
                    }
                } catch {}

                try {
                    const { data: matchedProducts } = await supabase.from('make_products')
                        .select('id, blueprint_url, product_drawing_url')
                        .limit(1000);
                    if (Array.isArray(matchedProducts)) {
                        for (const p of matchedProducts) {
                            if (
                                (p.blueprint_url && isMatchingAttachment(p.blueprint_url, rawRef)) ||
                                (p.product_drawing_url && isMatchingAttachment(p.product_drawing_url, rawRef))
                            ) {
                                return { authorized: true, canonicalKey: rawRef, isNas: true };
                            }
                        }
                    }
                } catch {}
            }

            return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
        }

        // 2. Staged Local Files (Narrow explicit policy: local file on disk staged in SQLite)
        if (rawRef.startsWith('file://') || /^[a-zA-Z]:[\\/]/.test(rawRef)) {
            if (db) {
                try {
                    const rawClean = rawRef.replace(/^file:\/\/\/?/, '');
                    const row = db.prepare(`
                        SELECT id, local_path, status, entity_type, entity_id, field_name FROM durable_uploads
                        WHERE local_path = ? OR local_path LIKE ?
                    `).get(rawClean, `%${rawClean}%`) as any;
                    if (row && row.status === 'staged_local' && fs.existsSync(row.local_path)) {
                        if (row.entity_type === 'make_orders' && row.entity_id) {
                            if (!allowTechnicalDrawings && row.field_name !== 'invoice_attachment_urls') {
                                return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                            }
                            const allowed = await resolveAndAuthorizeOrderId(row.entity_id, row.field_name === 'invoice_attachment_urls');
                            if (!allowed) return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                        } else if (row.entity_type === 'make_order_items' && row.entity_id) {
                            if (!allowTechnicalDrawings) {
                                return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                            }
                            const { data: item } = await supabase.from('make_order_items').select('order_id').eq('id', row.entity_id).maybeSingle();
                            const allowed = await resolveAndAuthorizeOrderId(item?.order_id, false);
                            if (!allowed) return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                        } else if (isSalespersonSession(session) || isFactoryRole(session)) {
                            return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                        }
                        return { authorized: true, canonicalKey: rawRef, isLocalPending: true };
                    }
                } catch {}
            }
            return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
        }

        // 3. Supabase Storage Object Key in private bucket 'make-order-files'
        const canonical = extractCanonicalSupabaseKey(rawRef);
        if (!canonical) {
            return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
        }

        const { fullKey, objectPath } = canonical;

        // (a) Verify in local SQLite registry by exact recorded remote_url_supabase.
        // A matching local record and nonempty owner metadata must NOT, by themselves, authorize a signed URL.
        // For an ordinary owned attachment, verify that the claimed owner row exists and actually contains the key.
        if (db) {
            try {
                const row = db.prepare(`
                    SELECT id, entity_type, entity_id, status, remote_url_supabase FROM durable_uploads
                    WHERE remote_url_supabase = ? OR remote_url_supabase = ?
                `).get(fullKey, objectPath) as any;

                if (row) {
                    const hasValidOwner = (row.entity_type === 'make_orders' || row.entity_type === 'make_order_items') && !!row.entity_id;
                    if (!hasValidOwner) {
                        // Unassociated buffered upload: cannot be signed
                        return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                    }

                    if (row.entity_type === 'make_orders') {
                        const { data: order } = await supabase.from('make_orders')
                            .select('id, salesman_id, approval_status, admin_approval_status, amount_due, pdf_urls, invoice_attachment_urls')
                            .eq('id', row.entity_id)
                            .maybeSingle();

                        if (order) {
                            const pdfs = Array.isArray(order.pdf_urls) ? order.pdf_urls : [];
                            const invs = Array.isArray(order.invoice_attachment_urls) ? order.invoice_attachment_urls : [];
                            const matchRef = (r: string) => {
                                const can = extractCanonicalSupabaseKey(r);
                                return r === rawRef || r === fullKey || r === objectPath || (can && can.objectPath === objectPath);
                            };
                            const inPdfs = pdfs.filter(Boolean).some(matchRef);
                            const inInvs = invs.filter(Boolean).some(matchRef);
                            if (!allowTechnicalDrawings && inPdfs && !inInvs) {
                                return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                            }
                            if ((inPdfs || inInvs) && await canAccessOrderRow(order, inInvs && !inPdfs)) {
                                return { authorized: true, canonicalKey: objectPath };
                            }
                        }
                        // Claimed order does not exist, lacks permission, or does not contain this attachment key
                        return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                    } else if (row.entity_type === 'make_order_items') {
                        if (!allowTechnicalDrawings) {
                            return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                        }
                        const { data: item } = await supabase.from('make_order_items')
                            .select('id, order_id, technical_drawing_url, pdf_urls')
                            .eq('id', row.entity_id)
                            .maybeSingle();

                        if (item) {
                            const pdfs = Array.isArray(item.pdf_urls) ? item.pdf_urls : [];
                            const itemRefs = [item.technical_drawing_url, ...pdfs].filter(Boolean);
                            const matches = itemRefs.some((r: string) => {
                                const can = extractCanonicalSupabaseKey(r);
                                return r === rawRef || r === fullKey || r === objectPath || (can && can.objectPath === objectPath);
                            });
                            if (matches && await resolveAndAuthorizeOrderId(item.order_id, false)) {
                                return { authorized: true, canonicalKey: objectPath };
                            }
                        }
                        // Claimed item does not exist, lacks permission, or does not contain this attachment key
                        return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
                    }
                }
            } catch {}
        }

        // (b) Verify in remote database make_orders (for attachments not in local upload queue)
        try {
            const orderMatch = objectPath.match(/^(\d+)\//);
            if (orderMatch) {
                const candidateOrderId = parseInt(orderMatch[1], 10);
                const { data: order } = await supabase.from('make_orders')
                    .select('id, salesman_id, approval_status, admin_approval_status, amount_due, pdf_urls, invoice_attachment_urls')
                    .eq('id', candidateOrderId)
                    .maybeSingle();

                if (order) {
                    const pdfs = Array.isArray(order.pdf_urls) ? order.pdf_urls : [];
                    const invs = Array.isArray(order.invoice_attachment_urls) ? order.invoice_attachment_urls : [];
                    const matchRef = (r: string) => {
                        const can = extractCanonicalSupabaseKey(r);
                        return r === rawRef || r === fullKey || r === objectPath || (can && can.objectPath === objectPath);
                    };
                    const inPdfs = pdfs.filter(Boolean).some(matchRef);
                    const inInvs = invs.filter(Boolean).some(matchRef);
                    if (!allowTechnicalDrawings && inPdfs && !inInvs) {
                        return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                    }
                    if ((inPdfs || inInvs) && await canAccessOrderRow(order, inInvs && !inPdfs)) {
                        return { authorized: true, canonicalKey: objectPath };
                    }
                }
            }

            let ordersQuery = supabase.from('make_orders')
                .select('id, salesman_id, approval_status, admin_approval_status, amount_due, pdf_urls, invoice_attachment_urls')
                .order('id', { ascending: false })
                .limit(500);
            if (isSalespersonSession(session)) {
                ordersQuery = ordersQuery.eq('salesman_id', Number(session.userId));
            }
            const { data: matchedOrders } = await ordersQuery;

            if (Array.isArray(matchedOrders)) {
                for (const o of matchedOrders) {
                    const pdfs = Array.isArray(o.pdf_urls) ? o.pdf_urls : [];
                    const invs = Array.isArray(o.invoice_attachment_urls) ? o.invoice_attachment_urls : [];
                    const matchRef = (r: string) => {
                        const can = extractCanonicalSupabaseKey(r);
                        return r === rawRef || r === fullKey || r === objectPath || (can && can.objectPath === objectPath);
                    };
                    const inPdfs = pdfs.filter(Boolean).some(matchRef);
                    const inInvs = invs.filter(Boolean).some(matchRef);
                    if (!allowTechnicalDrawings && inPdfs && !inInvs) {
                        return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                    }
                    if ((inPdfs || inInvs) && await canAccessOrderRow(o, inInvs && !inPdfs)) {
                        return { authorized: true, canonicalKey: objectPath };
                    }
                }
            }
        } catch (err: any) {
            console.warn('[isAuthorizedAttachment] make_orders check error:', err.message);
        }

        // (c) Verify in remote database make_order_items (for attachments not in local upload queue)
        try {
            const { data: matchedItems } = await supabase.from('make_order_items')
                .select('id, order_id, technical_drawing_url, pdf_urls')
                .order('id', { ascending: false })
                .limit(500);

            if (Array.isArray(matchedItems)) {
                for (const it of matchedItems) {
                    const pdfs = Array.isArray(it.pdf_urls) ? it.pdf_urls : [];
                    const itemRefs = [it.technical_drawing_url, ...pdfs].filter(Boolean);
                    const matches = itemRefs.some((r: string) => {
                        const can = extractCanonicalSupabaseKey(r);
                        return r === rawRef || r === fullKey || r === objectPath || (can && can.objectPath === objectPath);
                    });
                    if (matches) {
                        if (!allowTechnicalDrawings) {
                            return { authorized: false, error: 'Forbidden: Salesmen are not permitted to view or download restricted technical drawings.' };
                        }
                        if (await resolveAndAuthorizeOrderId(it.order_id, false)) {
                            return { authorized: true, canonicalKey: objectPath };
                        }
                    }
                }
            }
        } catch (err: any) {
            console.warn('[isAuthorizedAttachment] make_order_items check error:', err.message);
        }

        return { authorized: false, error: 'Forbidden: Attachment is unassociated or access is unauthorized.' };
    }

    // ── 1. Create Make Order ──────────────────────────────────────────────────
    ipcMain.handle('create-make-order', async (_e, rawOrder: any) => {
        try {
            const session = requireSession();
            const role = (session.role || '').toLowerCase();
            if (!canPlaceMakeOrder(session)) {
                throw new Error('Forbidden: your user group cannot place MAKE orders.');
            }
            if (role === 'factory_manager' || role === 'factory manager' || role === 'factory') {
                throw new Error('Forbidden: Factory Manager is strictly prohibited from creating orders.');
            }
            const parsed = CreateMakeOrderSchema.parse(rawOrder);
            const isAdmin = role === 'admin' || role === 'superadmin' || role === 'manager';
            if (!isAdmin && rawOrder.salesman_id && Number(rawOrder.salesman_id) !== session.userId) {
                throw new Error('Forbidden: Only administrators can place orders on behalf of another salesperson.');
            }
            const result = await MakeOrderService.createOrder(parsed as any, session);
            if (!result.success) {
                throw new Error(result.error);
            }
            return result;
        } catch (err: any) {
            console.error('[MAKE IPC] create-make-order error:', err);
            throw new Error(err.message || 'Failed to create order');
        }
    });

    // ── 2. Approve Make Order ─────────────────────────────────────────────────
    ipcMain.handle('approve-make-order', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            if (!canApproveOrder(session)) {
                throw new Error('Forbidden: You do not have permission to approve MAKE orders.');
            }

            const parsed = ApproveMakeOrderSchema.parse(rawPayload);

            // If an override is provided for a loss-making order, verify authorization
            if (parsed.override) {
                if (!canOverridePricing(session)) {
                    throw new Error('Forbidden: Only managers or administrators can authorize loss-making order approval.');
                }
                parsed.override.authorizedBy = session.fullName || session.username;
                (parsed.override as any).timestamp = (parsed.override as any).timestamp || new Date().toISOString();
            }

            const result = await MakeOrderService.approveOrder({
                orderId: Number(parsed.orderId),
                actorSession: session,
                override: parsed.override as any,
                notes: parsed.notes,
                expectedUpdatedAt: parsed.expectedUpdatedAt ?? parsed.expected_updated_at ?? null,
                expectedVersion: parsed.expectedVersion ?? parsed.expected_version ?? null
            });

            if (!result.success) {
                throw new Error(result.error);
            }
            return { success: true };
        } catch (err: any) {
            console.error('[MAKE IPC] approve-make-order error:', err);
            throw new Error(err.message || 'Failed to approve order');
        }
    });

    // ── 3. Designer Save Specs & Pricing ──────────────────────────────────────
    ipcMain.handle('make-designer-save-specs-and-pricing', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            const parsed = DesignerSaveSpecsAndPricingSchema.parse(rawPayload);
            const result = await MakeOrderService.saveDesignerSpecsAndPricing({
                orderId: Number(parsed.orderId),
                costPrice: parsed.costPrice ? Number(parsed.costPrice) : undefined,
                salePrice: parsed.salePrice !== undefined && parsed.salePrice !== null ? Number(parsed.salePrice) : null,
                items: parsed.items,
                actorSession: session,
                modificationReason: parsed.modificationReason,
                expectedUpdatedAt: parsed.expectedUpdatedAt ?? parsed.expected_updated_at ?? null,
                expectedVersion: parsed.expectedVersion ?? parsed.expected_version ?? null
            });
            if (!result.success) {
                return { error: result.error, conflict: result.conflict };
            }
            return result;
        } catch (err: any) {
            console.error('[MAKE IPC] make-designer-save-specs-and-pricing error:', err);
            return { error: err.message || 'Failed to save specifications and pricing' };
        }
    });

    // ── 4. Advance Production Stage ───────────────────────────────────────────
    ipcMain.handle('make-update-production-stage', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            if (!canAdvanceProduction(session)) {
                return { success: false, error: 'Forbidden: Insufficient privileges to advance production stage.' };
            }

            const parsed = UpdateProductionStageSchema.parse(rawPayload);

            // Reject arbitrary local filesystem paths from renderer
            if (parsed.photoPath) {
                return { success: false, error: 'Arbitrary filesystem paths are rejected. Use makePickAndUploadStagePhoto.' };
            }

            const canonicalPhotoUrls = Array.from(new Set(
                [parsed.photoUrl, ...(Array.isArray(parsed.photoUrls) ? parsed.photoUrls : [])]
                    .map((u) => toCanonicalProductionStorageUrl(u))
                    .filter(Boolean)
            ));
            let finalPhotoUrl = canonicalPhotoUrls[0] || null;

            // Safe in-memory Base64 upload if provided from camera/canvas (fails closed on invalid bytes or upload error)
            if (!finalPhotoUrl && parsed.photoBase64) {
                const matches = parsed.photoBase64.match(/^data:([A-Za-z0-9.+\/-]+);base64,(.+)$/);
                if (!matches || matches.length !== 3) {
                    return { success: false, error: 'Invalid stage image payload format.' };
                }
                const mimeType = matches[1];
                const ext = (mimeType.split('/')[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg');
                const fileBuffer = Buffer.from(matches[2], 'base64');
                const fileName = `stage_${Date.now()}.${ext}`;
                const validation = MakeCadService.validateBuffer(fileBuffer, fileName, 'photo');
                if (!validation.isValid) {
                    return { success: false, error: validation.error || 'Selected stage image failed content validation.' };
                }
                const uploadResult = await MakeCadService.uploadValidatedBuffer(
                    validation.fileBuffer,
                    validation.sanitizedFileName,
                    validation.mimeType,
                    `make-order-files/${parsed.orderId}/stages`
                );
                if (!uploadResult.success && !uploadResult.isPendingUpload) {
                    return { success: false, error: uploadResult.error || 'Failed to upload stage image to storage.' };
                }
                finalPhotoUrl = toCanonicalProductionStorageUrl(uploadResult.publicUrl || uploadResult.durableKey || null) || null;
                if (!finalPhotoUrl) {
                    return { success: false, error: 'Stage image upload succeeded without returning a persistent storage reference.' };
                }
                canonicalPhotoUrls.unshift(finalPhotoUrl);
            }

            const result = await MakeProductionService.advanceOrderStage({
                orderId: parsed.orderId,
                targetStage: parsed.stage,
                note: parsed.note,
                photoUrl: finalPhotoUrl,
                photoUrls: canonicalPhotoUrls,
                actorName: session.fullName || session.username,
                actorRole: session.role,
                actorUserId: session.userId,
                expectedUpdatedAt: parsed.expectedUpdatedAt ?? parsed.expected_updated_at ?? null,
                expectedVersion: parsed.expectedVersion ?? parsed.expected_version ?? null
            });

            if (result.success && ['ready to ship', 'ready for dispatch'].includes(String(parsed.stage || '').trim().toLowerCase())) {
                const { data: order, error: orderError } = await executeMakeRead(async client => await client.from('make_orders').select('id,bill_id,order_number,customer_name,customer_phone,shipping_address,delivery_address,amount_due').eq('id', parsed.orderId).maybeSingle(), 'load-make-order-for-shipping');
                if (orderError || !order) {
                    console.warn('[MAKE Shipping] Production completed, but shipping handoff could not load the order:', orderError?.message || 'Order not found');
                } else {
                    const { data: existingShipment, error: existingShipmentError } = await failoverEngine.executeRead(async client => await client.from('bill_shipping').select('id').eq('make_order_id', parsed.orderId).maybeSingle(), 'check-make-shipment-exists');
                    if (existingShipmentError) {
                        console.warn('[MAKE Shipping] Could not check for an existing shipment:', existingShipmentError.message);
                    } else if (!existingShipment) {
                        const handoff = await failoverEngine.executeWrite(async client => await client.from('bill_shipping').insert({
                            bill_id: order.bill_id || null,
                            make_order_id: order.id,
                            ship_to_name: order.customer_name || 'Customer',
                            ship_to_address: order.shipping_address || order.delivery_address || null,
                            ship_to_phone: order.customer_phone || null,
                            shipping_charge: 0,
                            status: 'ready_to_ship',
                            delivery_note: 'Transferred from MAKE production; logistics to arrange dispatch.'
                        }).select('id').single(), { table: 'bill_shipping', operation: 'insert' }, 'create-make-shipment-handoff');
                        const handoffRow = handoff.data as { id?: number } | null;
                        if (handoff.error || !handoffRow?.id) console.warn('[MAKE Shipping] Could not create shipping handoff:', handoff.error?.message || 'No shipment record returned');
                        else await failoverEngine.executeWrite(async client => await client.from('shipping_status_log').insert({
                            shipment_id: handoffRow.id,
                            bill_id: order.bill_id || null,
                            make_order_id: order.id,
                            status: 'ready_to_ship',
                            note: 'Order received from MAKE production and is ready for dispatch.',
                            updated_by: session.fullName || session.username,
                            updated_by_role: session.role
                        }), { table: 'shipping_status_log', operation: 'insert' }, 'log-make-shipment-handoff');
                    }
                }
            }

            return result;
        } catch (err: any) {
            console.error('[MAKE IPC] make-update-production-stage error:', err);
            return { success: false, error: err.message || 'Failed to advance stage' };
        }
    });

    // ── 5. Alter Order ────────────────────────────────────────────────────────
    ipcMain.handle('make-alter-order', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            const parsed = AlterMakeOrderSchema.parse(rawPayload);
            const result = await MakeOrderService.alterOrder({
                orderId: Number(parsed.orderId),
                changes: parsed.changes,
                itemChanges: parsed.itemChanges || parsed.items,
                reason: parsed.reason,
                actorSession: session,
                expectedUpdatedAt: parsed.expectedUpdatedAt ?? parsed.expected_updated_at ?? null,
                expectedVersion: parsed.expectedVersion ?? parsed.expected_version ?? null
            });
            return result;
        } catch (err: any) {
            console.error('[MAKE IPC] make-alter-order error:', err);
            return { error: err.message || 'Failed to alter order' };
        }
    });

    // ── 5B. Safe Order Cancellation (Auditable, Non-Destructive) ─────────────
    ipcMain.handle('make-cancel-order', async (_e, rawPayload: any) => {
        try {
            requireSession();
            const parsed = CancelMakeOrderSchema.parse(rawPayload);
            return await MakeOrderService.cancelOrder({
                orderId: Number(parsed.orderId),
                reason: parsed.reason,
                idempotencyKey: parsed.idempotencyKey,
                expectedUpdatedAt: parsed.expectedUpdatedAt ?? parsed.expected_updated_at ?? null,
                expectedVersion: parsed.expectedVersion ?? parsed.expected_version ?? null
            });
        } catch (err: any) {
            console.error('[MAKE IPC] make-cancel-order error:', err);
            return { success: false, error: err.message || 'Failed to cancel order' };
        }
    });

    // ── 6. Order Versions & Diff ──────────────────────────────────────────────
    ipcMain.handle('make-get-order-versions', async (_e, orderId: number) => {
        const session = requireSession();
        await assertOrderAccess(orderId, session);
        return MakeVersionService.getOrderVersions(orderId);
    });

    ipcMain.handle('make-get-version-diff', async (_e, rawPayload: any, maybeFrom?: number, maybeTo?: number) => {
        const session = requireSession();
        const orderId = typeof rawPayload === 'object' && rawPayload !== null ? rawPayload.orderId : rawPayload;
        await assertOrderAccess(orderId, session);
        const fromVersion = typeof rawPayload === 'object' && rawPayload !== null ? rawPayload.fromVersion : maybeFrom;
        const toVersion = typeof rawPayload === 'object' && rawPayload !== null ? rawPayload.toVersion : maybeTo;
        return MakeVersionService.getVersionDiff(orderId, fromVersion, toVersion);
    });

    // ── 7. Native Secure File Picker & Upload for Drawings ────────────────────
    ipcMain.handle('make-pick-and-upload-drawing', async (_e, { orderId, itemId }: { orderId: number; itemId?: number }) => {
        try {
            const session = requireSession();
            if (!canModifyMakeOrder(session)) {
                throw new Error('Forbidden: Session lacks MAKE order modification permissions');
            }
            await assertOrderAccess(orderId, session, { requireWrite: true });
            if (itemId !== undefined && itemId !== null) {
                const { data: ownedItem, error: itemLookupErr } = await supabase
                    .from('make_order_items')
                    .select('id, order_id')
                    .eq('id', Number(itemId))
                    .maybeSingle();
                if (itemLookupErr || !ownedItem || Number(ownedItem.order_id) !== Number(orderId)) {
                    return { success: false, error: 'Forbidden: Order item does not belong to the specified order.' };
                }
            }
            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('cad', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            const subfolder = itemId
                ? `make-order-files/${orderId}/items/${itemId}`
                : `make-order-files/${orderId}`;

            const meta = itemId
                ? { entityType: 'make_order_items', entityId: itemId, fieldName: 'technical_drawing_url' }
                : { entityType: 'make_orders', entityId: orderId, fieldName: 'pdf_urls' };

            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                meta
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { success: false, error: uploadResult.error || 'Failed to upload to storage' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { success: false, error: 'Failed to establish persistent storage reference' };
            }

            // Update item or order records with durable reference
            if (itemId) {
                const { data: item } = await supabase.from('make_order_items').select('pdf_urls, technical_drawing_url').eq('id', itemId).eq('order_id', orderId).maybeSingle();
                const existing: string[] = Array.isArray(item?.pdf_urls) ? item.pdf_urls : [];
                const combined = Array.from(new Set([...existing, persistentRef]));
                await supabase.from('make_order_items').update({
                    pdf_urls: combined,
                    technical_drawing_url: persistentRef
                }).eq('id', itemId).eq('order_id', orderId);
            } else {
                const { data: order } = await supabase.from('make_orders').select('pdf_urls').eq('id', orderId).maybeSingle();
                const existing: string[] = Array.isArray(order?.pdf_urls) ? order.pdf_urls : [];
                const combined = Array.from(new Set([...existing, persistentRef]));
                await supabase.from('make_orders').update({ pdf_urls: combined }).eq('id', orderId);
            }

            return {
                success: true,
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status,
                fileName: validation.sanitizedFileName,
                uploadId: uploadResult.uploadId
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-and-upload-drawing error:', err);
            return { success: false, error: err.message };
        }
    });

    ipcMain.handle('make-associate-order-attachment', async (_e, payload: { uploadId: string; orderId: number | string; itemId: number | string; fileRef: string }) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase();
        const elevated = ['admin', 'superadmin', 'manager', 'furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role);
        const { data: item, error: itemError } = await supabase.from('make_order_items').select('id, order_id').eq('id', Number(payload.itemId)).maybeSingle();
        if (itemError || !item || Number(item.order_id) !== Number(payload.orderId)) return { success: false, error: 'Order item not found.' };
        const { data: order, error: orderError } = await supabase.from('make_orders').select('id, salesman_id').eq('id', Number(payload.orderId)).maybeSingle();
        if (orderError || !order || (!elevated && Number(order.salesman_id) !== Number(session.userId))) return { success: false, error: 'Not authorized to attach a file to this order.' };
        const uploadId = String(payload.uploadId || '').trim();
        if (!/^upl_[0-9]+_[0-9a-f]+$/i.test(uploadId) || !payload.fileRef) return { success: false, error: 'Attachment reference is invalid.' };
        const associated = DurableUploadService.getInstance().associateUploadWithEntity(uploadId, { entityType: 'make_order_items', entityId: Number(payload.itemId), fieldName: 'technical_drawing_url' });
        const { data: current } = await supabase.from('make_order_items').select('pdf_urls').eq('id', Number(payload.itemId)).maybeSingle();
        const refs = Array.isArray(current?.pdf_urls) ? current.pdf_urls : [];
        const { error: saveError } = await supabase.from('make_order_items').update({ technical_drawing_url: payload.fileRef, pdf_urls: Array.from(new Set([...refs, payload.fileRef])) }).eq('id', Number(payload.itemId));
        if (saveError) return { success: false, error: saveError.message };
        return { success: true, associationPending: !associated };
    });

    // ── 8. Native Secure File Picker & Upload for Stage Photos ────────────────
    ipcMain.handle('make-pick-and-upload-stage-photo', async (_e, { orderId }: { orderId: number }) => {
        try {
            const session = requireSession();
            if (!canAdvanceProduction(session)) {
                return { success: false, error: 'Forbidden: Insufficient privileges to upload production stage photos.' };
            }
            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('photo', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            // Do NOT prematurely mutate make_orders.current_stage_photo before the user
            // submits the stage update; atomic persistence happens inside le_make_desktop_advance_stage.
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                `make-order-files/${orderId}/stages`
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { success: false, error: uploadResult.error || 'Failed to upload photo' };
            }

            const canonicalPublicUrl = toCanonicalProductionStorageUrl(uploadResult.publicUrl || undefined) || undefined;
            const persistentRef = canonicalPublicUrl || toCanonicalProductionStorageUrl(uploadResult.durableKey || undefined) || uploadResult.durableKey;
            if (!persistentRef) {
                return { success: false, error: 'Failed to obtain persistent photo reference' };
            }

            const previewDataUrl = validation.fileBuffer.length <= 4 * 1024 * 1024
                ? `data:${validation.mimeType};base64,${validation.fileBuffer.toString('base64')}`
                : undefined;

            return {
                success: true,
                publicUrl: canonicalPublicUrl,
                durableKey: persistentRef,
                previewDataUrl,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status,
                fileName: validation.sanitizedFileName,
                mimeType: validation.mimeType,
                fileSize: validation.fileSize,
                uploadId: uploadResult.uploadId
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-and-upload-stage-photo error:', err);
            return { success: false, error: err.message };
        }
    });

    // ── 9. Hardened Legacy Upload Handlers (Backward Compatibility) ───────────
    ipcMain.handle('make-upload-item-pdf', async (_e, { orderId, itemId, filePath }: any) => {
        try {
            const session = requireSession();
            if (!canModifyMakeOrder(session)) {
                return { error: 'Forbidden: Session lacks MAKE order modification permissions' };
            }
            if (filePath) {
                return { error: 'Arbitrary filesystem paths are rejected. Use the native file picker.' };
            }

            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('cad', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            const subfolder = `make-order-files/${orderId}/items/${itemId}`;
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                { entityType: 'make_order_items', entityId: itemId, fieldName: 'technical_drawing_url' }
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { error: uploadResult.error || 'Failed to upload drawing' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { error: 'Failed to establish persistent drawing reference' };
            }

            const { data: item } = await supabase.from('make_order_items').select('pdf_urls').eq('id', itemId).maybeSingle();
            const existing: string[] = Array.isArray(item?.pdf_urls) ? item.pdf_urls : [];
            const combined = Array.from(new Set([...existing, persistentRef]));
            await supabase.from('make_order_items').update({
                pdf_urls: combined,
                technical_drawing_url: persistentRef
            }).eq('id', itemId);

            return {
                success: true,
                paths: [persistentRef],
                allPaths: combined,
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status
            };
        } catch (err: any) {
            return { error: err?.message || 'Upload failed' };
        }
    });

    ipcMain.handle('make-upload-pdf', async (_e, { orderId, filePath }: any) => {
        try {
            const session = requireSession();
            if (!canModifyMakeOrder(session)) {
                return { error: 'Forbidden: Session lacks MAKE order modification permissions' };
            }
            if (filePath) {
                return { error: 'Arbitrary filesystem paths are rejected. Use the native file picker.' };
            }

            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('cad', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            const subfolder = `make-order-files/${orderId}`;
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                { entityType: 'make_orders', entityId: orderId, fieldName: 'pdf_urls' }
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { error: uploadResult.error || 'Failed to upload drawing' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { error: 'Failed to obtain persistent reference for uploaded drawing' };
            }

            const { data: order } = await supabase.from('make_orders').select('pdf_urls').eq('id', orderId).maybeSingle();
            const existing: string[] = Array.isArray(order?.pdf_urls) ? order.pdf_urls : [];
            const combined = Array.from(new Set([...existing, persistentRef]));
            await supabase.from('make_orders').update({ pdf_urls: combined }).eq('id', orderId);

            return {
                success: true,
                paths: [persistentRef],
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status
            };
        } catch (err: any) {
            return { error: err?.message || 'Upload failed' };
        }
    });

    // ── 10. PDF Storage URLs and Deletion ─────────────────────────────────────
    ipcMain.handle('make-get-pdf-urls', async (_e, orderId: number) => {
        const session = requireSession();
        await assertOrderAccess(orderId, session);
        if (!canViewTechnicalDrawingsSession(session)) {
            return [];
        }
        const { data: order } = await supabase.from('make_orders').select('pdf_urls').eq('id', orderId).maybeSingle();
        const paths: string[] = Array.isArray(order?.pdf_urls) ? order.pdf_urls : [];

        const signedUrls = await Promise.all(paths.map(async (p) => {
            return await resolveAttachmentUrl(p);
        }));
        return signedUrls.filter(u => u.url || u.isPending);
    });

    // ── Delete Order PDF (Hardened Authorization & Ownership Gate) ───────────
    ipcMain.handle('make-delete-pdf', async (_e, rawPayload: any) => {
        // 1. Session verification
        const session = requireSession();

        // 2. Authorization verification: caller must possess MAKE order modification permission
        if (!canModifyMakeOrder(session)) {
            throw new Error('Forbidden: Session lacks MAKE order modification permissions');
        }

        // 3. Schema & payload validation
        const parsed = DeleteOrderPdfSchema.parse(rawPayload);

        // 4. Strict attachment reference validation (reject traversal, illegal schemes, untrusted hosts)
        if (!isAllowedAttachmentReference(parsed.storagePath)) {
            throw new Error('Invalid or unsupported attachment reference');
        }

        // 5. Authoritative database lookup
        const { data: order, error: orderErr } = await supabase
            .from('make_orders')
            .select('id, status, pdf_urls')
            .eq('id', parsed.orderId)
            .maybeSingle();

        if (orderErr) {
            throw new Error(`Database error looking up order: ${orderErr.message}`);
        }
        if (!order) {
            throw new Error(`Order with ID ${parsed.orderId} not found`);
        }

        // 6. Verify caller permission on this specific order (e.g. post-production requires Admin)
        if (!canModifyMakeOrder(session, order)) {
            throw new Error(`Order #${parsed.orderId} is in "${order.status}". Only Administrators can modify this order.`);
        }

        // 7. Verify attachment ownership: must actually belong to this order
        const currentPdfs: string[] = Array.isArray(order.pdf_urls) ? order.pdf_urls : [];
        const matchIndex = currentPdfs.findIndex(p => isMatchingAttachment(p, parsed.storagePath));
        if (matchIndex === -1) {
            throw new Error(`Attachment "${parsed.storagePath}" does not belong to order #${parsed.orderId}`);
        }

        // 8. Execute update and assert affected rows > 0 (fail closed)
        const remaining = currentPdfs.filter((_, idx) => idx !== matchIndex);
        const { data: updateRes, error: updateErr, count } = await supabase
            .from('make_orders')
            .update({ pdf_urls: remaining }, { count: 'exact' })
            .eq('id', parsed.orderId)
            .select('id');

        if (updateErr) {
            throw new Error(`Database error removing attachment: ${updateErr.message}`);
        }
        const affectedCount = Array.isArray(updateRes) ? updateRes.length : (updateRes ? 1 : (count ?? 0));
        if (affectedCount === 0) {
            throw new Error(`Order attachment deletion failed: 0 rows affected for order #${parsed.orderId}`);
        }

        // 9. Safe post-update cleanup of cloud copy if buffered in Supabase (preserving metadata on failure)
        try {
            const can = extractCanonicalSupabaseKey(parsed.storagePath);
            if (can) {
                const uploadService = DurableUploadService.getInstance();
                await uploadService.pruneCloudCopy('make-order-files', can.fullKey, 0);
            }
        } catch (cleanupErr) {
            console.warn('[make-delete-pdf] Background cloud cleanup deferred/failed:', cleanupErr);
        }

        return { success: true };
    });

    // ── Delete Item PDF / Technical Drawing (Hardened Authorization Gate) ────
    ipcMain.handle('make-delete-item-pdf', async (_e, rawPayload: any) => {
        // 1. Session verification
        const session = requireSession();

        // 2. Authorization verification
        if (!canModifyMakeOrder(session)) {
            throw new Error('Forbidden: Session lacks MAKE order modification permissions');
        }

        // 3. Schema & payload validation
        const parsed = DeleteItemPdfSchema.parse(rawPayload);

        // 4. Strict attachment reference validation
        if (!isAllowedAttachmentReference(parsed.storagePath)) {
            throw new Error('Invalid or unsupported attachment reference');
        }

        // 5. Authoritative item database lookup
        const { data: item, error: itemErr } = await supabase
            .from('make_order_items')
            .select('id, order_id, pdf_urls, technical_drawing_url')
            .eq('id', parsed.itemId)
            .maybeSingle();

        if (itemErr) {
            throw new Error(`Database error looking up item: ${itemErr.message}`);
        }
        if (!item) {
            throw new Error(`Item with ID ${parsed.itemId} not found`);
        }

        // 6. Verify item relationship to parent order
        if (!item.order_id) {
            throw new Error(`Item #${parsed.itemId} has no associated parent order`);
        }
        if (parsed.orderId !== undefined && Number(item.order_id) !== Number(parsed.orderId)) {
            throw new Error(`Item #${parsed.itemId} belongs to order #${item.order_id}, not order #${parsed.orderId}`);
        }

        // 7. Verify parent order exists and caller has permission to modify it
        const { data: parentOrder, error: parentErr } = await supabase
            .from('make_orders')
            .select('id, status')
            .eq('id', item.order_id)
            .maybeSingle();

        if (parentErr) {
            throw new Error(`Database error verifying parent order: ${parentErr.message}`);
        }
        if (!parentOrder) {
            throw new Error(`Parent order #${item.order_id} not found for item #${item.id}`);
        }
        if (!canModifyMakeOrder(session, parentOrder)) {
            throw new Error(`Parent order #${item.order_id} is in "${parentOrder.status}". Only Administrators can modify this order.`);
        }

        // 8. Verify attachment ownership: must belong to this item
        const currentPdfs: string[] = Array.isArray(item.pdf_urls) ? item.pdf_urls : [];
        const pdfMatchIndex = currentPdfs.findIndex(p => isMatchingAttachment(p, parsed.storagePath));
        const techMatch = item.technical_drawing_url && isMatchingAttachment(item.technical_drawing_url, parsed.storagePath);

        if (pdfMatchIndex === -1 && !techMatch) {
            throw new Error(`Attachment "${parsed.storagePath}" does not belong to item #${parsed.itemId}`);
        }

        // 9. Compute updated item values
        const remaining = pdfMatchIndex !== -1
            ? currentPdfs.filter((_, idx) => idx !== pdfMatchIndex)
            : currentPdfs;

        const newTechUrl = techMatch
            ? (remaining.length > 0 ? remaining[0] : null)
            : item.technical_drawing_url;

        // 10. Execute update and assert affected rows > 0 (fail closed)
        const { data: updateRes, error: updateErr, count } = await supabase
            .from('make_order_items')
            .update({
                pdf_urls: remaining,
                technical_drawing_url: newTechUrl
            }, { count: 'exact' })
            .eq('id', parsed.itemId)
            .select('id');

        if (updateErr) {
            throw new Error(`Database error removing item attachment: ${updateErr.message}`);
        }
        const affectedCount = Array.isArray(updateRes) ? updateRes.length : (updateRes ? 1 : (count ?? 0));
        if (affectedCount === 0) {
            throw new Error(`Item attachment deletion failed: 0 rows affected for item #${parsed.itemId}`);
        }

        // 11. Safe post-update cleanup of cloud copy if buffered in Supabase
        try {
            const can = extractCanonicalSupabaseKey(parsed.storagePath);
            if (can) {
                const uploadService = DurableUploadService.getInstance();
                await uploadService.pruneCloudCopy('make-order-files', can.fullKey, 0);
            }
        } catch (cleanupErr) {
            console.warn('[make-delete-item-pdf] Background cloud cleanup deferred/failed:', cleanupErr);
        }

        return { success: true };
    });

    ipcMain.handle('make-download-pdf', async (_e, { url, fileName }: { url: string; fileName: string }) => {
        try {
            const session = requireSession();
            if (!canViewMakeOrders(session)) {
                throw new Error('Forbidden: Session lacks MAKE permissions');
            }
            if (!url || typeof url !== 'string' || !url.trim()) {
                throw new Error('Invalid or malformed attachment reference');
            }
            const auth = await isAuthorizedAttachment(url, session);
            if (!auth.authorized || !auth.canonicalKey) {
                throw new Error('Forbidden: Attachment is unassociated or access is unauthorized.');
            }
            const { app, shell } = await import('electron');
            const tempDir = app.getPath('temp');
            const res = await downloadPdfFromNas(auth.canonicalKey, fileName, tempDir);
            if (res.success && res.path) {
                await shell.openPath(res.path);
            }
            return res;
        } catch (e: any) {
            console.error('[make-download-pdf] Download error:', e);
            return { success: false, error: e?.message || 'Download error' };
        }
    });

    ipcMain.handle('make-resolve-attachment-url', async (_e, rawUrl: string) => {
        const session = requireSession();
        if (!canViewMakeOrders(session)) {
            throw new Error('Forbidden: Session lacks MAKE permissions');
        }
        if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
            throw new Error('Invalid or malformed attachment reference');
        }
        const auth = await isAuthorizedAttachment(rawUrl, session);
        if (!auth.authorized || !auth.canonicalKey) {
            throw new Error('Forbidden: Attachment is unassociated or access is unauthorized.');
        }
        return await resolveAttachmentUrl(auth.canonicalKey);
    });

    // ── 11. Parts & Dimensions CRUD ──────────────────────────────────────────
    ipcMain.handle('make-get-order-parts', async (_e, orderId: number) => {
        const session = requireSession();
        await assertOrderAccess(orderId, session);
        const { data, error } = await supabase.from('make_order_parts').select('*').eq('order_id', orderId).order('sort_order', { ascending: true });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('make-upsert-part', async (_e, part: any) => {
        const session = requireSession();
        if (!canModifyMakeOrder(session)) {
            return { error: 'Forbidden: Session lacks MAKE order modification permissions' };
        }
        const partName = typeof part?.part_name === 'string' ? part.part_name.trim() : '';
        if (!partName) {
            return { error: 'Part name is required.' };
        }
        if (part?.id) {
            const partId = Number(part.id);
            if (!Number.isInteger(partId) || partId <= 0) {
                return { error: 'Invalid part ID.' };
            }
            const { data: existingPart, error: existingErr } = await supabase
                .from('make_order_parts')
                .select('id, order_id')
                .eq('id', partId)
                .maybeSingle();
            if (existingErr || !existingPart) {
                return { error: existingErr?.message || 'Part not found.' };
            }
            await assertOrderAccess(existingPart.order_id, session, { requireWrite: true });
            const { data, error } = await supabase.from('make_order_parts')
                .update({
                    part_name: partName,
                    length: part.length ?? '',
                    width: part.width ?? '',
                    height: part.height ?? '',
                    notes: part.notes ?? '',
                    sort_order: Number(part.sort_order) || 0,
                })
                .eq('id', partId)
                .select()
                .maybeSingle();
            if (error) return { error: error.message };
            return decryptObject(data);
        } else {
            const orderId = Number(part?.order_id);
            if (!Number.isInteger(orderId) || orderId <= 0) {
                return { error: 'Valid order ID is required.' };
            }
            await assertOrderAccess(orderId, session, { requireWrite: true });
            const { data, error } = await supabase.from('make_order_parts')
                .insert({
                    order_id: orderId,
                    part_name: partName,
                    length: part.length || '',
                    width: part.width || '',
                    height: part.height || '',
                    notes: part.notes || '',
                    sort_order: Number(part.sort_order) || 0,
                })
                .select()
                .maybeSingle();
            if (error) return { error: error.message };
            return decryptObject(data);
        }
    });

    ipcMain.handle('make-delete-part', async (_e, partId: number) => {
        const session = requireSession();
        if (!canModifyMakeOrder(session)) {
            return { error: 'Forbidden: Session lacks MAKE order modification permissions' };
        }
        const numericPartId = Number(partId);
        if (!Number.isInteger(numericPartId) || numericPartId <= 0) {
            return { error: 'Invalid part ID.' };
        }
        const { data: existingPart, error: fetchErr } = await supabase
            .from('make_order_parts')
            .select('id, order_id')
            .eq('id', numericPartId)
            .maybeSingle();
        if (fetchErr || !existingPart) {
            return { error: fetchErr?.message || 'Part not found.' };
        }
        await assertOrderAccess(existingPart.order_id, session, { requireWrite: true });
        const { error } = await supabase.from('make_order_parts').delete().eq('id', numericPartId);
        return error ? { error: error.message } : { success: true };
    });

    ipcMain.handle('make-get-alteration-log', async (_e, orderId: number) => {
        const session = requireSession();
        await assertOrderAccess(orderId, session);
        const { data } = await supabase.from('make_order_alteration_log')
            .select('*').eq('order_id', orderId).order('altered_at', { ascending: false });
        return decryptRows(data || []);
    });

    // ── 12. Secured Product Catalog Operations ────────────────────────────────
    ipcMain.handle('make-get-catalog-products', async (_e, { search, activeOnly }: any = {}) => {
        requireSession();
        const queryFn = async (client: any) => {
            let q = client.from('make_products')
                .select('*, specifications:make_product_specifications(*), sizes:make_product_sizes!make_product_sizes_product_id_fkey(*), colors:make_product_colors(*), images:make_product_images(*)')
                .order('created_at', { ascending: false });

            const qSearch = search ? quotePostgrestFilterValue(`%${escapeIlikeTerm(search)}%`) : null;
            if (activeOnly) q = q.eq('is_active', true);
            if (qSearch) q = q.or(`product_name.ilike.${qSearch},product_code.ilike.${qSearch},category.ilike.${qSearch},description.ilike.${qSearch}`);

            const res = await q;

            // If the images join fails (PGRST200: missing relationship on Cloud), retry without images
            if (res.error?.code === 'PGRST200' && res.error?.message?.includes('make_product_images')) {
                console.warn('[make-get-catalog-products] make_product_images relationship missing (Cloud fallback), retrying without images join.');
                let q2 = client.from('make_products')
                    .select('*, specifications:make_product_specifications(*), sizes:make_product_sizes!make_product_sizes_product_id_fkey(*), colors:make_product_colors(*)')
                    .order('created_at', { ascending: false });
                if (activeOnly) q2 = q2.eq('is_active', true);
                if (qSearch) q2 = q2.or(`product_name.ilike.${qSearch},product_code.ilike.${qSearch},category.ilike.${qSearch},description.ilike.${qSearch}`);
                const fallbackRes = await q2;
                // Ensure products have empty images array for consistent shape
                if (fallbackRes.data) {
                    for (const p of fallbackRes.data) {
                        (p as any).images = [];
                    }
                }
                return fallbackRes;
            }

            return res;
        };

        const { data, error, databaseUsed } = await executeMakeRead(queryFn, 'make-get-catalog-products');
        if (error) {
            console.error(`[make-get-catalog-products] Query failed on ${databaseUsed}:`, error);
            throw error;
        }

        const products = decryptRows((data as any) || []);

        // The catalog can contain both legacy product-owned attribute rows and
        // normalized links to global attributes. Join both representations so
        // products created from costing requests and Place Order resolve exactly
        // the same way as products created in the catalog editor.
        const catalogProductIds = products.map((p: any) => Number(p.id)).filter((id: number) => Number.isInteger(id) && id > 0);
        if (catalogProductIds.length) {
            const activeClient = failoverEngine.getActiveClient();
            const [specLinks, sizeLinks, colorLinks] = await Promise.all([
                activeClient.from('make_product_specification_links').select('product_id,spec:make_product_specifications(*)').in('product_id', catalogProductIds),
                activeClient.from('make_product_size_links').select('product_id,size:make_product_sizes(*)').in('product_id', catalogProductIds),
                activeClient.from('make_product_color_links').select('product_id,color:make_product_colors(*)').in('product_id', catalogProductIds)
            ]);
            const attributeErrors = [specLinks.error, sizeLinks.error, colorLinks.error].filter(Boolean);
            const blockingAttributeErrors = attributeErrors.filter((error: any) => !isMissingOptionalProductAttributeLinkError(error));
            if (blockingAttributeErrors.length) {
                throw new Error(`Product attributes could not be loaded: ${blockingAttributeErrors.map((e: any) => e.message).join('; ')}`);
            }
            if (attributeErrors.length) {
                console.warn('[make-get-catalog-products] One or more normalized attribute-link tables are not present on the active database; using available legacy attributes.', attributeErrors.map((error: any) => error.code));
            }
            mergeLinkedProductAttributes(products, {
                specifications: specLinks.error ? [] : specLinks.data || [],
                sizes: sizeLinks.error ? [] : sizeLinks.data || [],
                colors: colorLinks.error ? [] : colorLinks.data || []
            });
        }

        // Aggregate purchased counts from make_order_items for returned products only (bounded to first 100 to avoid huge joins)
        try {
            const productIds = products.map((p: any) => p.id).filter(Boolean);
            if (productIds.length > 0 && productIds.length <= 100) {
                const activeClient = failoverEngine.getActiveClient();
                const { data: orderItems } = await activeClient
                    .from('make_order_items')
                    .select('product_id, product_name, quantity')
                    .in('product_id', productIds);
                if (orderItems && orderItems.length > 0) {
                    const countMap: Record<number, number> = {};
                    const nameCountMap: Record<string, number> = {};
                    for (const it of orderItems) {
                        const qty = Number(it.quantity) || 1;
                        if (it.product_id) countMap[it.product_id] = (countMap[it.product_id] || 0) + qty;
                        if (it.product_name) nameCountMap[it.product_name] = (nameCountMap[it.product_name] || 0) + qty;
                    }
                    for (const p of products) {
                        p.purchased_count = countMap[p.id] || nameCountMap[p.product_name] || 0;
                    }
                }
            }
        } catch (e) {
            console.warn('[make-get-catalog-products] Could not aggregate order counts:', e);
        }

        // Aggregate multi-category links for returned products
        try {
            const productIds = products.map((p: any) => p.id).filter(Boolean);
            if (productIds.length > 0) {
                const activeClient = failoverEngine.getActiveClient();
                const [catLinksRes, allCatsRes] = await Promise.all([
                    activeClient.from('make_product_category_links').select('product_id, category_id').in('product_id', productIds),
                    activeClient.from('make_product_categories').select('id, name')
                ]);
                const catMap = new Map((allCatsRes.data || []).map((c: any) => [c.id, c.name]));
                const linksMap = new Map<number, number[]>();
                (catLinksRes.data || []).forEach((link: any) => {
                    const list = linksMap.get(link.product_id) || [];
                    list.push(link.category_id);
                    linksMap.set(link.product_id, list);
                });
                for (const p of products) {
                    const ids = linksMap.get(p.id) || (p.category_id ? [p.category_id] : []);
                    p.category_ids = ids;
                    p.categories = ids.map(id => ({ id, name: catMap.get(id) || p.category || '' }));
                }
            }
        } catch (e) {
            for (const p of products) {
                p.category_ids = p.category_id ? [p.category_id] : [];
                p.categories = p.category_id ? [{ id: p.category_id, name: p.category || '' }] : [];
            }
        }

        // Map single size and blueprint info
        for (const p of products) {
            if (p.size_id && p.sizes && Array.isArray(p.sizes)) {
                p.size = p.sizes.find((s: any) => s.id === p.size_id) || p.sizes[0] || null;
            } else if (p.sizes && Array.isArray(p.sizes) && p.sizes.length > 0) {
                p.size = p.sizes[0];
                p.size_id = p.size.id;
            }
            if (p.size) {
                const numericDims = p.size.length && p.size.width
                    ? `${p.size.length} × ${p.size.width}${p.size.height ? ` × ${p.size.height}` : ''} ${p.size.unit || 'mm'}`
                    : (p.size.diameter ? `${p.size.height ? `${p.size.height} × ` : ''}Ø${p.size.diameter} ${p.size.unit || 'mm'}` : null);
                const rawLabel = String(p.size.size_label || p.size.label || '').trim();
                const isGenericOrRedundant = !rawLabel
                    || ['executive table', 'executive desk', 'standard size', 'standard dimensions', 'standard', 'default'].includes(rawLabel.toLowerCase())
                    || (numericDims && rawLabel.toLowerCase().replace(/[×x*]/g, 'x').replace(/\s+/g, '') === numericDims.toLowerCase().replace(/[×x*]/g, 'x').replace(/\s+/g, ''));
                p.size_label = (numericDims && isGenericOrRedundant)
                    ? numericDims
                    : (rawLabel && numericDims ? `${rawLabel} — ${numericDims}` : (rawLabel || numericDims || null));
            }
        }

        // Enforce permissions & redact fields
        const session = SessionManager.getSession();
        const canViewCost = session ? canViewCostPriceSession(session) : false;
        const canViewSale = session ? canViewSalePriceSession(session) : false;
        const canViewMaxDiscount = session ? canViewMaxDiscountSession(session) : false;
        const canViewBlueprint = session ? canViewBlueprintSession(session) : false;
        const canViewProductDrawing = session ? canViewProductDrawingSession(session) : false;

        for (const p of products) {
            const requestionLinked = Boolean(p.requestion_item_id);
            const productCanViewCost = requestionLinked && session
                ? (canManageCatalog(session) || isSessionMainFactoryManager(session))
                : canViewCost;
            const productCanViewSale = requestionLinked && session
                ? (canManageCatalog(session) || isCostingRequester(session))
                : canViewSale;
            stripUnauthorizedProductFields(p, {
                canViewCost: productCanViewCost,
                canViewSale: productCanViewSale,
                canViewMaxDiscount,
                canViewBlueprint,
                canViewProductDrawing,
            });
        }

        return products;
    });

    ipcMain.handle('make-save-catalog-product', async (_e, rawProduct: any) => {
        const session = requireSession();
        if (!canManageCatalog(session)) {
            throw new Error('Forbidden: Catalog modification requires Administrator or Furniture Designer privileges.');
        }

        const product = CatalogProductSchema.parse(rawProduct);

        // Authoritatively validate catalog pricing and discount ranges
        const validPricing = MakePricingService.validateCatalogProductPricing(product);
        if (!validPricing.isValid) {
            throw new Error(validPricing.error);
        }

        const isUpdate = Boolean(product.id);
        const canEditCost = canEditCostPriceSession(session);
        const canEditSale = canEditSalePriceSession(session);
        const hasExplicitCostInput = product.cost_price !== undefined && product.cost_price !== null && String(product.cost_price).trim() !== '';
        const hasExplicitSaleInput = product.sale_price !== undefined && product.sale_price !== null && String(product.sale_price).trim() !== '';
        // Cost price permissions enforcement: if unauthorized to edit cost, preserve on update or null on create
        let costPriceToWrite: number | null | undefined = hasExplicitCostInput ? validPricing.costPrice : null;
        if (!canEditCost) {
            if (isUpdate) {
                costPriceToWrite = undefined;
            } else {
                costPriceToWrite = null;
            }
        }
        const salePriceToWrite: number | null | undefined = canEditSale
            ? (hasExplicitSaleInput ? validPricing.salePrice : null)
            : (isUpdate ? undefined : null);

        // Extract multi-category IDs
        const categoriesProvided = Array.isArray((product as any).category_ids) || Array.isArray((product as any).categoryIds) ||
            Object.prototype.hasOwnProperty.call(product, 'category_id') || Object.prototype.hasOwnProperty.call(product, 'category');
        const rawCatIds = (product.category_ids || product.categoryIds || (product.category_id ? [product.category_id] : [])) as any[];
        const categoryIds = rawCatIds.map(Number).filter(id => !isNaN(id) && id > 0);

        let resolvedCategoryId: number | null = null;
        let resolvedCategoryName: string | null = null;

        if (categoryIds.length > 0) {
            resolvedCategoryId = categoryIds[0];
            const { data: catRows, error: catError } = await executeMakeRead(async client =>
                client.from('make_product_categories').select('id, name').in('id', categoryIds),
                'resolve-category-ids'
            );
            if (catError) throw catError;
            if ((catRows || []).length !== categoryIds.length) throw new Error('One or more selected product categories are unavailable. Refresh the global attributes and try again.');
            if (catRows && catRows.length > 0) {
                resolvedCategoryName = catRows.map((c: any) => c.name).join(', ');
            }
        } else if (product.category) {
            const { data: catRow } = await executeMakeRead(async client =>
                client.from('make_product_categories').select('id, name').ilike('name', product.category!.trim()).maybeSingle(),
                'resolve-category-name'
            );
            if (catRow) {
                resolvedCategoryId = (catRow as any).id;
                resolvedCategoryName = (catRow as any).name;
                categoryIds.push((catRow as any).id);
            } else {
                resolvedCategoryName = product.category.trim();
            }
        }

        const validateGlobalAttributeIds = async (table: string, rawIds: unknown, operation: string): Promise<number[] | undefined> => {
            if (!Array.isArray(rawIds)) return undefined;
            const ids = [...new Set(rawIds.map(Number).filter(id => Number.isInteger(id) && id > 0))];
            if (!ids.length) return [];
            const { data, error } = await executeMakeRead(async client =>
                await client.from(table).select('id').is('product_id', null).eq('is_active', true).in('id', ids), operation);
            if (error) throw error;
            const foundIds = new Set((data || []).map((row: any) => Number(row.id)));
            if (ids.some(id => !foundIds.has(id))) throw new Error(`One or more selected ${table.replace('make_product_', '').replace(/s$/, '')} attributes are inactive or unavailable. Refresh the global attributes and try again.`);
            return ids;
        };
        const specIds = await validateGlobalAttributeIds('make_product_specifications', (product as any).specIds, 'validate-catalog-global-specifications');
        const sizeIds = await validateGlobalAttributeIds('make_product_sizes', (product as any).sizeIds, 'validate-catalog-global-sizes');
        const colorIds = await validateGlobalAttributeIds('make_product_colors', (product as any).colorIds, 'validate-catalog-global-colors');

        const effectiveSizeId = (product as any).size_id !== undefined
            ? ((product as any).size_id ? Number((product as any).size_id) : null)
            : ((product as any).sizeId !== undefined ? ((product as any).sizeId ? Number((product as any).sizeId) : null) : undefined);
        const effectiveBlueprintUrl = (product as any).blueprint_url !== undefined
            ? (product as any).blueprint_url
            : (product as any).blueprintUrl;
        const effectiveProductDrawingUrl = (product as any).product_drawing_url !== undefined
            ? (product as any).product_drawing_url
            : (product as any).productDrawingUrl;

        const writePayload: any = isUpdate ? {
            product_code: product.product_code,
            product_name: product.product_name,
            description: product.description || null,
            category_id: resolvedCategoryId,
            category: resolvedCategoryName,
            main_image: product.main_image || null,
            is_active: product.is_active !== undefined ? product.is_active : true,
            updated_at: new Date().toISOString()
        } : {
            product_code: product.product_code,
            product_name: product.product_name,
            description: product.description || null,
            category_id: resolvedCategoryId,
            category: resolvedCategoryName,
            main_image: product.main_image || null,
            is_active: product.is_active !== undefined ? product.is_active : true,
            created_by: session.fullName || session.username
        };
        if (costPriceToWrite !== undefined) {
            writePayload.cost_price = costPriceToWrite;
        }
        if (salePriceToWrite !== undefined) writePayload.sale_price = salePriceToWrite;
        if (canEditSale) {
            writePayload.max_discount_type = validPricing.maxDiscountType;
            writePayload.max_discount_value = validPricing.maxDiscountValue;
        } else if (!isUpdate) {
            writePayload.max_discount_type = null;
            writePayload.max_discount_value = null;
        }
        if (effectiveSizeId !== undefined) {
            writePayload.size_id = effectiveSizeId;
        }
        if (effectiveBlueprintUrl !== undefined) {
            writePayload.blueprint_url = effectiveBlueprintUrl ? MakeOrderService.normalizeAttachmentReference(effectiveBlueprintUrl) : null;
        }
        if (effectiveProductDrawingUrl !== undefined) {
            writePayload.product_drawing_url = effectiveProductDrawingUrl ? MakeOrderService.normalizeAttachmentReference(effectiveProductDrawingUrl) : null;
        }

        let writeResult = await failoverEngine.executeWrite(
            async (client) => {
                if (isUpdate) {
                    return await (client.from('make_products') as any).update(writePayload).eq('id', product.id).select().single();
                } else {
                    return await (client.from('make_products') as any).insert(writePayload).select().single();
                }
            },
            {
                table: 'make_products',
                operation: isUpdate ? 'update' : 'insert',
                primaryKey: isUpdate ? { name: 'id', value: product.id } : undefined,
                data: writePayload
            },
            isUpdate ? 'update-product' : 'insert-product'
        );

        // Fallback: If DB schema does not yet have pricing columns, retry without them
        if (writeResult.error) {
            const msg = writeResult.error.message || '';
            if (/cost_price|sale_price|max_discount/i.test(msg)) {
                console.warn('[make-save-catalog-product] Fallback: DB schema missing pricing/discount columns, retrying without them.');
                const fallbackPayload = { ...writePayload };
                delete fallbackPayload.cost_price;
                delete fallbackPayload.sale_price;
                delete fallbackPayload.max_discount_type;
                delete fallbackPayload.max_discount_value;
                writeResult = await failoverEngine.executeWrite(
                    async (client) => {
                        if (isUpdate) {
                            return await (client.from('make_products') as any).update(fallbackPayload).eq('id', product.id).select().single();
                        } else {
                            return await (client.from('make_products') as any).insert(fallbackPayload).select().single();
                        }
                    },
                    {
                        table: 'make_products',
                        operation: isUpdate ? 'update' : 'insert',
                        primaryKey: isUpdate ? { name: 'id', value: product.id } : undefined,
                        data: fallbackPayload
                    },
                    isUpdate ? 'update-product-fallback' : 'insert-product-fallback'
                );
            }
        }

        if (writeResult.error) throw writeResult.error;
        const savedData = writeResult.data as any;

        // Save the selected global attributes through normalized junction links.
        try {
            await syncProductAttributeLinks(Number(savedData.id), {
                categoryIds: categoriesProvided ? categoryIds : undefined,
                specIds,
                sizeIds,
                colorIds
            });
        } catch (attributeError: any) {
            if (!isUpdate) {
                await failoverEngine.executeWrite(
                    async client => await client.from('make_products').delete().eq('id', savedData.id),
                    { table: 'make_products', operation: 'delete', primaryKey: { name: 'id', value: savedData.id } },
                    'rollback-product-without-attributes'
                );
            }
            throw new Error(`Product attributes could not be saved; the catalog was not marked complete. ${attributeError?.message || attributeError}`);
        }

        MakeSearchService.invalidateCache();
        return savedData;
    });

    ipcMain.handle('make-delete-catalog-product', async (_e, id: number) => {
        const session = requireSession();
        if (!canManageCatalog(session)) {
            throw new Error('Forbidden: Catalog modification requires Administrator or Manager privileges.');
        }
        const writeResult = await failoverEngine.executeWrite(
            async client => client.from('make_products').delete().eq('id', id),
            { table: 'make_products', operation: 'delete', primaryKey: { name: 'id', value: id } },
            'delete-catalog-product'
        );
        if (writeResult.error) throw writeResult.error;
        MakeSearchService.invalidateCache();
        return { success: true };
    });

    ipcMain.handle('make-save-spec', async (_e, rawSpec: any) => {
        const session = requireSession();
        const spec = CatalogSpecSchema.parse(rawSpec);
        const isGlobal = !spec.product_id;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global specification modification requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }

        const specImageUrl = spec.image_url || null;
        const payload: Record<string, any> = {
            spec_code: spec.spec_code || null,
            spec_name: spec.spec_name,
            spec_details: spec.spec_details || null,
            is_active: spec.is_active !== undefined ? spec.is_active : true
        };

        const isMissingImageColumn = (e: any) =>
            !!e && (e.code === 'PGRST204' || e.code === '42703') && /image_url/i.test(String(e.message || ''));

        const writeSpec = async (body: any) => {
            const q = supabase.from('make_product_specifications');
            return spec.id
                ? await q.update(body).eq('id', spec.id).select().single()
                : await q.insert({ ...body, product_id: spec.product_id }).select().single();
        };

        const result = await writeSpec(specImageUrl ? { ...payload, image_url: specImageUrl } : payload);
        if (result.error) {
            if (specImageUrl && isMissingImageColumn(result.error)) {
                throw new Error('Saving specification with an image requires database migration 066 (image_url column). Please contact your administrator.');
            }
            throw result.error;
        }

        const data = result.data;
        MakeSearchService.invalidateCache();
        return data;
    });

    ipcMain.handle('make-delete-spec', async (_e, id: number) => {
        const session = requireSession();
        const { data: spec } = await executeMakeRead(
            async client => client.from('make_product_specifications').select('product_id').eq('id', id).maybeSingle(),
            'check-spec-global'
        );
        const isGlobal = !spec || (spec as any).product_id === null;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global specification deletion requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }
        const writeResult = await failoverEngine.executeWrite(
            async client => client.from('make_product_specifications').delete().eq('id', id),
            { table: 'make_product_specifications', operation: 'delete', primaryKey: { name: 'id', value: id } },
            'delete-spec'
        );
        if (writeResult.error) throw writeResult.error;
        MakeSearchService.invalidateCache();
        return { success: true };
    });

    ipcMain.handle('make-save-size', async (_e, rawSize: any) => {
        const session = requireSession();
        const size = CatalogSizeSchema.parse(rawSize);
        const isGlobal = !size.product_id;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global size modification requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }

        const payload = {
            product_id: size.product_id,
            spec_id: size.spec_id || null,
            size_label: size.size_label || null,
            length: size.length ? parseFloat(String(size.length)) : null,
            width: size.width ? parseFloat(String(size.width)) : null,
            height: size.height ? parseFloat(String(size.height)) : null,
            diameter: size.diameter ? parseFloat(String(size.diameter)) : null,
            unit: size.unit || 'mm',
            is_active: size.is_active !== undefined ? size.is_active : true
        };

        if (size.id) {
            const { data, error } = await supabase.from('make_product_sizes').update(payload).eq('id', size.id).select().single();
            if (error) throw error;
            MakeSearchService.invalidateCache();
            return data;
        } else {
            const { data, error } = await supabase.from('make_product_sizes').insert(payload).select().single();
            if (error) throw error;
            MakeSearchService.invalidateCache();
            return data;
        }
    });

    ipcMain.handle('make-delete-size', async (_e, id: number) => {
        const session = requireSession();
        const { data: size } = await executeMakeRead(
            async client => client.from('make_product_sizes').select('product_id').eq('id', id).maybeSingle(),
            'check-size-global'
        );
        const isGlobal = !size || (size as any).product_id === null;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global size deletion requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }
        const writeResult = await failoverEngine.executeWrite(
            async client => client.from('make_product_sizes').delete().eq('id', id),
            { table: 'make_product_sizes', operation: 'delete', primaryKey: { name: 'id', value: id } },
            'delete-size'
        );
        if (writeResult.error) throw writeResult.error;
        MakeSearchService.invalidateCache();
        return { success: true };
    });

    ipcMain.handle('make-save-color', async (_e, rawColor: any) => {
        const session = requireSession();
        const color = CatalogColorSchema.parse(rawColor);
        const isGlobal = !color.product_id;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global color modification requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }

        const payload = {
            product_id: color.product_id,
            spec_id: color.spec_id || null,
            color_name: color.color_name,
            color_code: color.color_code || null,
            image_url: color.image_url || null,
            is_active: color.is_active !== undefined ? color.is_active : true
        };

        if (color.id) {
            const { data, error } = await supabase.from('make_product_colors').update(payload).eq('id', color.id).select().single();
            if (error) throw error;
            MakeSearchService.invalidateCache();
            return data;
        } else {
            const { data, error } = await supabase.from('make_product_colors').insert(payload).select().single();
            if (error) throw error;
            MakeSearchService.invalidateCache();
            return data;
        }
    });

    ipcMain.handle('make-delete-color', async (_e, id: number) => {
        const session = requireSession();
        const { data: color } = await executeMakeRead(
            async client => client.from('make_product_colors').select('product_id').eq('id', id).maybeSingle(),
            'check-color-global'
        );
        const isGlobal = !color || (color as any).product_id === null;
        if (isGlobal ? !canManageGlobalProductAttributes(session) : !canManageCatalog(session)) {
            throw new Error(`Forbidden: ${isGlobal ? 'Global color deletion requires "manage_global_product_attributes" permission.' : 'Catalog modification requires Administrator or Manager privileges.'}`);
        }
        const writeResult = await failoverEngine.executeWrite(
            async client => client.from('make_product_colors').delete().eq('id', id),
            { table: 'make_product_colors', operation: 'delete', primaryKey: { name: 'id', value: id } },
            'delete-color'
        );
        if (writeResult.error) throw writeResult.error;
        MakeSearchService.invalidateCache();
        return { success: true };
    });

    ipcMain.handle('make-get-product-purchase-history', async (_e, productId: number) => {
        const session = requireSession();
        const roleLower = (session.role || '').toLowerCase().trim();
        if (!canViewMakeOrders(session)) {
            throw new Error('Forbidden: Session lacks MAKE permissions');
        }
        if (isAuditorSession(session) || ['operator', 'production'].includes(roleLower)) {
            throw new Error('Forbidden: Your role cannot view product purchase history.');
        }
        const safeProdId = Number(productId);
        if (!Number.isFinite(safeProdId) || safeProdId <= 0) {
            return { totalQuantity: 0, orderCount: 0, totalRevenue: 0, history: [] };
        }
        try {
            const { data: prod } = await supabase.from('make_products').select('id, product_name, product_code').eq('id', safeProdId).single();
            if (!prod) return { totalQuantity: 0, orderCount: 0, totalRevenue: 0, history: [] };

            const quotedProductName = quotePostgrestFilterValue(prod.product_name || '');
            const { data: items, error } = await supabase
                .from('make_order_items')
                .select(`
                    *,
                    order:make_orders(
                        id, salesman_id, order_number, customer_name, customer_phone, delivery_address,
                        location_landmark, receiver_name, receiver_phone, status,
                        approval_status, current_version, salesperson_name, designer_name,
                        created_at, delivery_date, cost_price, sale_price
                    )
                `)
                .or(`product_id.eq.${safeProdId},product_name.eq.${quotedProductName}`)
                .order('created_at', { ascending: false });

            if (error) {
                console.error('[make-get-product-purchase-history] Error:', error);
                return { totalQuantity: 0, orderCount: 0, totalRevenue: 0, history: [] };
            }

            const showCost = canViewCostPriceSession(session);
            const showSale = canViewSalePriceSession(session);
            const isFactory = isFactoryRole(session);
            const isSales = isSalespersonSession(session);

            const safeItems = decryptRows(items || []).filter((item: any) => {
                if (isSales) {
                    return Number(item.order?.salesman_id) === Number(session.userId);
                }
                if (isFactory) {
                    return item.order?.approval_status === 'sales_approved';
                }
                return true;
            });

            let totalQuantity = 0;
            let totalRevenue = 0;
            const distinctOrderIds = new Set<number>();

            const history = safeItems.map((item: any) => {
                const qty = Number(item.quantity) || 1;
                totalQuantity += qty;
                if (item.order?.id) distinctOrderIds.add(item.order.id);
                const itemPrice = Number(item.item_sale_price) || (item.order?.sale_price ? (Number(item.order.sale_price) / (Number(item.order.quantity) || 1)) : 0);
                if (showSale) {
                    totalRevenue += (itemPrice * qty);
                }

                return {
                    id: item.id,
                    order_id: item.order_id,
                    order_number: item.order?.order_number || `#${item.order_id}`,
                    customer_name: isFactory ? undefined : (item.order?.customer_name || '—'),
                    customer_phone: isFactory ? undefined : (item.order?.customer_phone || '—'),
                    location_landmark: isFactory ? undefined : (item.order?.location_landmark || '—'),
                    delivery_address: isFactory ? undefined : (item.order?.delivery_address || '—'),
                    salesperson_name: item.order?.salesperson_name || 'Direct / Internal',
                    designer_name: item.order?.designer_name || '—',
                    status: item.order?.status || 'Placed',
                    approval_status: item.order?.approval_status || 'sales_approved',
                    created_at: item.created_at || item.order?.created_at,
                    delivery_date: item.order?.delivery_date,
                    spec_name: item.spec_name || 'Standard Spec',
                    size_label: item.size_label || 'Standard Dimensions',
                    color_name: item.color_name || 'Standard Color',
                    quantity: qty,
                    item_cost_price: showCost && item.item_cost_price !== null && item.item_cost_price !== undefined && item.item_cost_price !== '' && Number.isFinite(Number(item.item_cost_price))
                        ? Number(item.item_cost_price)
                        : null,
                    item_sale_price: showSale && itemPrice > 0 ? itemPrice : null,
                    total_sale_price: showSale && itemPrice > 0 ? (itemPrice * qty) : null,
                    salesperson_note: item.salesperson_note || ''
                };
            });

            return {
                productId,
                productName: prod.product_name,
                productCode: prod.product_code,
                totalQuantity,
                orderCount: distinctOrderIds.size,
                totalRevenue: showSale ? totalRevenue : 0,
                history
            };
        } catch (err: any) {
            console.error('[make-get-product-purchase-history] Catch:', err);
            return { totalQuantity: 0, orderCount: 0, totalRevenue: 0, history: [] };
        }
    });

    // ── 13. Order Items with Drawings & Manufacturing Information ───────────────
    ipcMain.handle('make-get-order-items', async (_e, orderId: number) => {
        const session = requireSession();
        await assertOrderAccess(orderId, session);
        const { data, error } = await supabase
            .from('make_order_items')
            .select('*')
            .eq('order_id', orderId)
            .order('id', { ascending: true });

        if (error) throw error;
        const decrypted = decryptRows(data || []);
        const sessionRole = (session.role || '').toLowerCase().trim();
        const isFactory = ['factory_manager', 'factory manager', 'factory'].includes(sessionRole);
        const allowDrawings = canViewTechnicalDrawingsSession(session);

        // Hydrate linked catalog product records & authoritative specifications/sizes/colors (read-only)
        const productIds = Array.from(new Set(decrypted.map((item: any) => Number(item.product_id)).filter((id: number) => Number.isInteger(id) && id > 0)));
        const specIds = Array.from(new Set(decrypted.map((item: any) => Number(item.spec_id)).filter((id: number) => Number.isInteger(id) && id > 0)));
        const sizeIds = Array.from(new Set(decrypted.map((item: any) => Number(item.size_id)).filter((id: number) => Number.isInteger(id) && id > 0)));
        const colorIds = Array.from(new Set(decrypted.map((item: any) => Number(item.color_id)).filter((id: number) => Number.isInteger(id) && id > 0)));

        const [productsRes, specsRes, sizesRes, colorsRes] = await Promise.all([
            productIds.length
                ? supabase.from('make_products').select('id,product_code,product_name,description,blueprint_url,product_drawing_url').in('id', productIds)
                : Promise.resolve({ data: [], error: null }),
            specIds.length
                ? supabase.from('make_product_specifications').select('id,spec_name,spec_details').in('id', specIds)
                : Promise.resolve({ data: [], error: null }),
            sizeIds.length
                ? supabase.from('make_product_sizes').select('id,size_label,length,width,height,diameter,unit').in('id', sizeIds)
                : Promise.resolve({ data: [], error: null }),
            colorIds.length
                ? supabase.from('make_product_colors').select('id,color_name,color_code').in('id', colorIds)
                : Promise.resolve({ data: [], error: null })
        ]);

        const productsById = new Map<string, any>((productsRes?.data || []).map((p: any) => [String(p.id), p]));
        const specsById = new Map<string, any>((specsRes?.data || []).map((s: any) => [String(s.id), s]));
        const sizesById = new Map<string, any>((sizesRes?.data || []).map((s: any) => [String(s.id), s]));
        const colorsById = new Map<string, any>((colorsRes?.data || []).map((c: any) => [String(c.id), c]));

        const itemsWithDrawings = await Promise.all(decrypted.map(async (item: any) => {
            const product = item.product_id ? productsById.get(String(item.product_id)) : null;
            const catalogSpec = item.spec_id ? specsById.get(String(item.spec_id)) : null;
            const catalogSize = item.size_id ? sizesById.get(String(item.size_id)) : null;
            const catalogColor = item.color_id ? colorsById.get(String(item.color_id)) : null;

            let resolvedDrawings: Array<{ path: string; name: string; url: string; isPending?: boolean; source?: string }> = [];
            if (allowDrawings) {
                const candidateRefs: Array<{ ref: string; source: string }> = [];
                const pushRef = (ref: unknown, source: string) => {
                    if (typeof ref !== 'string') return;
                    const trimmed = ref.trim();
                    if (!trimmed) return;
                    if (!candidateRefs.some((c) => isMatchingAttachment(c.ref, trimmed))) {
                        candidateRefs.push({ ref: trimmed, source });
                    }
                };
                pushRef(item.technical_drawing_url, 'order_item');
                if (Array.isArray(item.pdf_urls)) {
                    for (const p of item.pdf_urls) pushRef(p, 'order_item');
                }
                if (product?.blueprint_url) pushRef(product.blueprint_url, 'product_blueprint');
                if (product?.product_drawing_url) pushRef(product.product_drawing_url, 'product_drawing');

                const resolved = await Promise.all(candidateRefs.map(async ({ ref, source }) => {
                    const r = await resolveAttachmentUrl(ref);
                    return { ...r, source };
                }));
                resolvedDrawings = resolved.filter(d => d.url || d.isPending);
            }

            const manufacturingInfo = buildItemManufacturingInfo(
                item,
                product,
                catalogSpec,
                catalogSize,
                catalogColor,
                resolvedDrawings,
                allowDrawings
            );

            if (isFactory) {
                // Factory Manager receives full manufacturing info + technical drawings,
                // while sale prices and customer/sales notes remain strictly stripped.
                return {
                    id: item.id,
                    order_id: item.order_id,
                    product_id: item.product_id,
                    product_name: item.product_name,
                    product_code: item.product_code || product?.product_code || null,
                    quantity: item.quantity,
                    spec_name: item.spec_name || catalogSpec?.spec_name || null,
                    spec_details: item.spec_details || catalogSpec?.spec_details || null,
                    size_label: item.size_label || catalogSize?.size_label || null,
                    dimensions_text: item.dimensions_text || null,
                    custom_dimensions: item.custom_dimensions || null,
                    is_customized: Boolean(item.is_customized),
                    color_name: item.color_name || catalogColor?.color_name || null,
                    color_code: catalogColor?.color_code || null,
                    item_cost_price: item.item_cost_price,
                    production_blueprint_url: product?.blueprint_url || null,
                    product_drawing_url: product?.product_drawing_url || null,
                    drawings: resolvedDrawings,
                    manufacturing_info: manufacturingInfo
                };
            }

            if (!allowDrawings) {
                // Salesman / unauthorized roles NEVER receive restricted technical drawings
                // (while retaining full manufacturing specifications: name, qty, size, colour, quality).
                const safeItem: any = {
                    ...item,
                    product_code: item.product_code || product?.product_code || null,
                    color_code: catalogColor?.color_code || null,
                    drawings: [],
                    manufacturing_info: manufacturingInfo
                };
                delete safeItem.technical_drawing_url;
                delete safeItem.pdf_urls;
                delete safeItem.blueprint_url;
                delete safeItem.product_drawing_url;
                delete safeItem.production_blueprint_url;
                return safeItem;
            }

            return {
                ...item,
                product_code: item.product_code || product?.product_code || null,
                color_code: catalogColor?.color_code || null,
                product_drawing_url: product?.product_drawing_url || null,
                production_blueprint_url: product?.blueprint_url || null,
                drawings: resolvedDrawings,
                manufacturing_info: manufacturingInfo
            };
        }));

        const canViewCost = canViewCostPriceSession(session);
        const canViewSale = canViewSalePriceSession(session);
        const canViewMaxDiscount = canViewMaxDiscountSession(session);

        return itemsWithDrawings.map((it: any) => {
            const itemCopy = { ...it };
            if (!canViewCost) {
                delete itemCopy.item_cost_price;
                delete itemCopy.cost_price;
                delete itemCopy.total_cost;
            }
            if (!canViewSale) {
                delete itemCopy.item_sale_price;
                delete itemCopy.unit_sale_price;
                delete itemCopy.total_sale_price;
                delete itemCopy.final_item_price;
                delete itemCopy.total_sale;
            }
            if (!canViewMaxDiscount) {
                delete itemCopy.max_discount_type;
                delete itemCopy.max_discount_value;
                delete itemCopy.discount_type;
                delete itemCopy.discount_value;
                delete itemCopy.discount_amount;
            }
            return itemCopy;
        });
    });

    ipcMain.handle('make-remove-order-item', async (_e, rawPayload: { orderId: number; itemId: number; expectedUpdatedAt?: string | null; expectedVersion?: number | null }) => {
        const session = requireSession();
        const result = await MakeOrderService.removeOrderItem({
            orderId: Number(rawPayload?.orderId),
            itemId: Number(rawPayload?.itemId),
            actorSession: session,
            expectedUpdatedAt: rawPayload?.expectedUpdatedAt ?? null,
            expectedVersion: rawPayload?.expectedVersion ?? null
        });
        if (!result.success) return { success: false, conflict: result.conflict, error: result.error };
        return { success: true };
    });

    ipcMain.handle('make-update-order-item-quantity', async (_e, rawPayload: { orderId: number; itemId: number; quantity: number; expectedUpdatedAt?: string | null; expectedVersion?: number | null }) => {
        const session = requireSession();
        const result = await MakeOrderService.updateDesignerOrderItemQuantity({
            orderId: Number(rawPayload?.orderId),
            itemId: Number(rawPayload?.itemId),
            quantity: Number(rawPayload?.quantity),
            actorSession: session,
            expectedUpdatedAt: rawPayload?.expectedUpdatedAt ?? null,
            expectedVersion: rawPayload?.expectedVersion ?? null
        });
        if (!result.success) return { success: false, conflict: result.conflict, error: result.error };
        return { success: true };
    });

    // ── 14. Dashboard Stats ───────────────────────────────────────────────────
    ipcMain.handle('make-get-dashboard-stats', async () => {
        const session = requireSession();
        if (!canViewMakeOrders(session)) {
            throw new Error('Forbidden: Session lacks MAKE permissions');
        }
        const role = (session?.role || '').toLowerCase();
        const isSales = ['salesperson', 'salesman', 'sales'].includes(role);
        if (isSales && !session?.userId) return { total: 0, totalOrders: 0, pending: 0, inProgress: 0, readyForDispatch: 0, delivered: 0, completed: 0, cancelled: 0, byStatus: {}, pendingDelivery: [], recent: [], recentOrders: [] };
        let orderStatsQuery = supabase.from('make_orders')
            .select('status, priority, created_at, furniture_name, designer_name, id')
            .order('created_at', { ascending: false });
        if (isSales) orderStatsQuery = orderStatsQuery.eq('salesman_id', session!.userId) as any;
        const { data: allOrders } = await orderStatsQuery;

        const orders = allOrders || [];
        const total = orders.length;
        const inProgress = orders.filter(o =>
            ['Cutting & Woodworking', 'Metalwork', 'Polish & Paint', 'Upholstery', 'Packaging & QC', 'Work in process', 'Production On Going', 'Primary QC', 'Color Ongoing', 'Color Ongoing (oven)', 'QC Final', 'In Production', 'Welding', 'Painting'].includes(o.status)
        ).length;
        const readyForDispatch = orders.filter(o => ['Dispatch', 'Ready to Ship', 'Ready for Dispatch'].includes(o.status)).length;
        const delivered = orders.filter(o => ['Delivered', 'Completed'].includes(o.status)).length;
        const cancelled = orders.filter(o => ['Cancelled', 'Canceled'].includes(o.status)).length;
        const completed = readyForDispatch + delivered;
        const pending = orders.filter(o => ['Pending Approval', 'Awaiting Pricing', 'Pricing Done', 'Placed'].includes(o.status)).length;

        const byStatus: Record<string, number> = {};
        for (const o of orders) {
            byStatus[o.status] = (byStatus[o.status] || 0) + 1;
        }

        const pendingDelivery = orders.filter(o => ['Dispatch', 'Ready to Ship', 'Ready for Dispatch'].includes(o.status));
        const recent = orders.slice(0, 10);

        return {
            total,
            totalOrders: total,
            pending,
            pendingApproval: pending,
            inProgress,
            inProduction: inProgress,
            readyForDispatch,
            delivered,
            completed,
            cancelled,
            byStatus,
            stageBreakdown: byStatus,
            pendingDelivery,
            recent,
            recentOrders: recent
        };
    });

    // ── 15. Delete Order (Designer / Admin Only, Financial Guard) ─────────────
    const handleDeleteOrder = async (rawPayload: any) => {
        try {
            const session = requireSession();
            const parsed = DeleteMakeOrderSchema.parse(
                typeof rawPayload === 'object' && rawPayload !== null && 'orderId' in rawPayload
                    ? rawPayload
                    : { orderId: rawPayload }
            );

            const result = await MakeOrderService.deleteOrder(parsed.orderId, session);
            return result;
        } catch (err: any) {
            console.error('[MAKE IPC] delete-order error:', err);
            return { success: false, error: err.message || 'Failed to delete order' };
        }
    };

    ipcMain.handle('delete-make-order', async (_e, payload: any) => handleDeleteOrder(payload));
    ipcMain.handle('make-delete-order', async (_e, payload: any) => handleDeleteOrder(payload));

    // ── 16. Intelligent Whole-Catalog Product Search ──────────────────────────
    ipcMain.handle('make-search-products', async (_e, rawPayload: any) => {
        requireSession();
        try {
            const parsed = SearchCatalogProductsSchema.parse(rawPayload || {});
            return await MakeSearchService.searchProducts(parsed);
        } catch (err: any) {
            console.error('[MAKE IPC] make-search-products error:', err);
            return [];
        }
    });

    // ── 16B. Global Order Search ──────────────────────────────────────────────
    ipcMain.handle('make-search-orders', async (_e, rawPayload: any) => {
        const session = requireSession();
        if (!canViewMakeOrders(session)) {
            throw new Error('Forbidden: Session lacks MAKE order viewing permissions');
        }
        try {
            const parsed = rawPayload || {};
            const orders = await MakeSearchService.searchOrders({
                query: parsed.query,
                status: parsed.status,
                limit: parsed.limit
            });

            const role = (session.role || '').toLowerCase();
            if (['salesperson', 'salesman', 'sales'].includes(role)) {
                if (!session?.userId) return [];
                const canViewSale = !!session?.permissions?.view_product_sale_price;
                return (orders || []).filter((o: any) => Number(o.salesman_id) === Number(session.userId)).map((o: any) => {
                    const { current_stage_photo: _currentPhoto, stage_photo_url: _stagePhoto, factory_photo_url: _factoryPhoto, ...safe } = o;
                    if (!canViewSale) {
                        delete safe.sale_price;
                        delete safe.custom_price;
                        delete safe.final_price;
                        delete safe.total_sale_price;
                        delete safe.money_received;
                    }
                    if (safe.custom_details && typeof safe.custom_details === 'object') {
                        const { current_stage_photo: _customPhoto, stage_photo_url: _customStagePhoto, ...details } = safe.custom_details;
                        if (!canViewSale) {
                            delete details.subtotal;
                            delete details.final_price;
                            delete details.money_received;
                        }
                        safe.custom_details = details;
                    }
                    return safe;
                });
            }
            if (role === 'factory_manager' || role === 'factory manager' || role === 'factory') {
                return (orders || [])
                    .filter((o: any) => o.approval_status === 'sales_approved' && (!Number(o.amount_due || 0) || o.admin_approval_status === 'approved'))
                    .map((o: any) => {
                        const { sale_price, custom_price, final_price, total_sale_price, money_received, amount_due, payment_status, customer_name, customer_phone, customer_email, shipping_address, delivery_address, location_landmark, receiver_name, receiver_phone, ...rest } = o;
                        if (rest.custom_details && typeof rest.custom_details === 'object') {
                            const { subtotal, final_price: cFinal, money_received: cRec, amount_due: cDue, payment_status: cStat, ...safeDetails } = rest.custom_details;
                            rest.custom_details = safeDetails;
                        }
                        return rest;
                    });
            }

            const isPrivileged = ['admin', 'superadmin', 'manager'].includes(role);
            if (isPrivileged) {
                return orders;
            }

            const showCost = canViewCostPriceSession(session);
            const showSale = canViewSalePriceSession(session);
            const isLimitedProd = ['operator', 'production', 'viewer'].includes(role);
            return (orders || []).map((o: any) => {
                const safe: any = { ...o };
                if (!showCost) {
                    delete safe.cost_price;
                }
                if (!showSale) {
                    delete safe.sale_price;
                    delete safe.custom_price;
                    delete safe.final_price;
                    delete safe.total_sale_price;
                    delete safe.money_received;
                    delete safe.amount_due;
                    delete safe.discount_type;
                    delete safe.discount_value;
                    delete safe.discount_amount;
                }
                if (isLimitedProd) {
                    delete safe.customer_name;
                    delete safe.customer_phone;
                    delete safe.customer_email;
                    delete safe.shipping_address;
                    delete safe.delivery_address;
                    delete safe.location_landmark;
                    delete safe.receiver_name;
                    delete safe.receiver_phone;
                }
                if (safe.custom_details && typeof safe.custom_details === 'object') {
                    const details: any = { ...safe.custom_details };
                    if (!showCost) delete details.cost_price;
                    if (!showSale) {
                        delete details.subtotal;
                        delete details.final_price;
                        delete details.money_received;
                        delete details.amount_due;
                    }
                    safe.custom_details = details;
                }
                return safe;
            });
        } catch (err: any) {
            console.error('[MAKE IPC] make-search-orders error:', err);
            return [];
        }
    });

    // ── 16C. Automatic Order Number Generation ─────────────────────────────────
    ipcMain.handle('make-get-next-order-number', async () => {
        requireSession();
        try {
            return await MakeOrderService.generateUniqueOrderNumber();
        } catch (err: any) {
            console.error('[MAKE IPC] make-get-next-order-number error:', err);
            return MakeOrderService.generateOrderNumber();
        }
    });

    // ── 17. Global Product Attributes (Categories, Specs, Sizes, Colors) ─────
    ipcMain.handle('make-get-global-attributes', async () => {
        requireSession();
        try {
            const res = await executeMakeRead(async (client) => {
                const [categoriesRes, specsRes, sizesRes, colorsRes] = await Promise.all([
                    client.from('make_product_categories').select('*').order('name', { ascending: true }),
                    client.from('make_product_specifications').select('*').is('product_id', null).order('spec_name', { ascending: true }),
                    client.from('make_product_sizes').select('*').is('product_id', null).order('size_label', { ascending: true }),
                    client.from('make_product_colors').select('*').is('product_id', null).order('color_name', { ascending: true })
                ]);

                return {
                    data: {
                        categories: decryptRows(categoriesRes.data || []),
                        specs: decryptRows(specsRes.data || []),
                        sizes: decryptRows(sizesRes.data || []),
                        colors: decryptRows(colorsRes.data || [])
                    },
                    error: categoriesRes.error || specsRes.error || sizesRes.error || colorsRes.error
                };
            }, 'make-get-global-attributes');

            return res.data || { categories: [], specs: [], sizes: [], colors: [] };
        } catch (err: any) {
            console.error('[MAKE IPC] make-get-global-attributes error:', err);
            return { categories: [], specs: [], sizes: [], colors: [] };
        }
    });

    ipcMain.handle('make-save-global-attribute', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            if (!canManageGlobalProductAttributes(session)) {
                return { success: false, error: 'Forbidden: Global attribute management requires "manage_global_product_attributes" permission.' };
            }

            const normalized = normalizeGlobalAttributePayload(rawPayload);
            const parsed = GlobalAttributeSchema.parse(normalized);
            const db = supabase; // Operational MAKE Master (NAS)

            if (parsed.type === 'category') {
                const categoryName = (parsed.category_name || parsed.name || '').trim();
                if (!categoryName) {
                    return { success: false, error: 'Category name is required.' };
                }
                const payload: any = {
                    name: categoryName,
                    code: parsed.code || parsed.spec_code || null,
                    description: parsed.description || parsed.details || parsed.spec_details || null,
                    is_active: parsed.is_active !== undefined ? parsed.is_active : true
                };
                if (parsed.id) {
                    const { data, error } = await db.from('make_product_categories').update(payload).eq('id', parsed.id).select().single();
                    if (error) throw error;
                    // Auto-sync products that point to this category ID to ensure single source of truth
                    await db.from('make_products').update({ category: categoryName }).eq('category_id', parsed.id);
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                } else {
                    const { data, error } = await db.from('make_product_categories').insert(payload).select().single();
                    if (error) throw error;
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                }
            } else if (parsed.type === 'spec') {
                const specName = (parsed.spec_name || parsed.name || '').trim();
                if (!specName) {
                    return { success: false, error: 'Specification name is required.' };
                }
                const payload: any = {
                    product_id: null,
                    spec_name: specName,
                    spec_code: parsed.spec_code || parsed.code || null,
                    spec_details: parsed.spec_details || parsed.details || null,
                    is_active: parsed.is_active !== undefined ? parsed.is_active : true
                };
                // image_url is an optional column on make_product_specifications (see migration 066).
                // Only send it when provided so databases without the column keep working for specs without images.
                const specImageUrl = parsed.image_url || null;
                const writeSpec = async (body: any) => {
                    const q = db.from('make_product_specifications');
                    return parsed.id
                        ? await q.update(body).eq('id', parsed.id).select().single()
                        : await q.insert(body).select().single();
                };
                const isMissingImageColumn = (e: any) =>
                    !!e && (e.code === 'PGRST204' || e.code === '42703') && /image_url/i.test(String(e.message || ''));

                const result = await writeSpec(specImageUrl ? { ...payload, image_url: specImageUrl } : payload);
                if (result.error) {
                    if (specImageUrl && isMissingImageColumn(result.error)) {
                        return {
                            success: false,
                            error: 'Saving specification with an image requires database migration 066 (image_url column). Please contact your administrator.'
                        };
                    }
                    throw result.error;
                }
                const data = result.data;
                MakeSearchService.invalidateCache();
                return { success: true, attribute: data };
            } else if (parsed.type === 'size') {
                const rawLabel = (parsed.size_label || parsed.name || '').trim();
                const sizeLabel = (rawLabel && rawLabel.toLowerCase() !== 'null' && rawLabel.toLowerCase() !== 'undefined') ? rawLabel : null;
                const payload: any = {
                    product_id: null,
                    size_label: sizeLabel,
                    length: parsed.length ? parseFloat(String(parsed.length)) : null,
                    width: parsed.width ? parseFloat(String(parsed.width)) : null,
                    height: parsed.height ? parseFloat(String(parsed.height)) : null,
                    diameter: parsed.diameter ? parseFloat(String(parsed.diameter)) : null,
                    unit: parsed.unit || 'mm',
                    is_active: parsed.is_active !== undefined ? parsed.is_active : true
                };
                if (parsed.id) {
                    const { data, error } = await db.from('make_product_sizes').update(payload).eq('id', parsed.id).select().single();
                    if (error) throw error;
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                } else {
                    const { data, error } = await db.from('make_product_sizes').insert(payload).select().single();
                    if (error) throw error;
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                }
            } else if (parsed.type === 'color') {
                const colorName = (parsed.color_name || parsed.name || '').trim();
                if (!colorName) {
                    return { success: false, error: 'Color name is required.' };
                }
                const payload: any = {
                    product_id: null,
                    color_name: colorName,
                    color_code: parsed.color_code || parsed.code || null,
                    image_url: parsed.image_url || null,
                    is_active: parsed.is_active !== undefined ? parsed.is_active : true
                };
                if (parsed.id) {
                    const { data, error } = await db.from('make_product_colors').update(payload).eq('id', parsed.id).select().single();
                    if (error) throw error;
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                } else {
                    const { data, error } = await db.from('make_product_colors').insert(payload).select().single();
                    if (error) throw error;
                    MakeSearchService.invalidateCache();
                    return { success: true, attribute: data };
                }
            }
            return { success: false, error: 'Invalid attribute type' };
        } catch (err: any) {
            console.error('[MAKE IPC] make-save-global-attribute error:', err);
            return { success: false, error: err.message || 'Failed to save global attribute' };
        }
    });

    ipcMain.handle('make-delete-category', async (_e, id: number | string) => {
        try {
            const session = requireSession();
            if (!canManageGlobalProductAttributes(session)) {
                return { success: false, error: 'Forbidden: Category deletion requires "manage_global_product_attributes" permission.' };
            }

            const catId = Number(id);
            // 1. Fetch category name
            const { data: cat } = await supabase.from('make_product_categories').select('id, name').eq('id', catId).maybeSingle();
            if (!cat) {
                return { success: false, error: 'Category not found.' };
            }

            // 2. Check for referencing products
            const { data: referencingProducts, error: countErr } = await supabase
                .from('make_products')
                .select('id, product_name')
                .or(`category_id.eq.${catId},category.eq.${quotePostgrestFilterValue(cat.name)}`);

            if (countErr) throw countErr;

            if (referencingProducts && referencingProducts.length > 0) {
                const count = referencingProducts.length;
                const sampleNames = referencingProducts.slice(0, 5).map(p => `"${p.product_name}"`).join(', ');
                const moreSuffix = count > 5 ? ` and ${count - 5} more` : '';
                return {
                    success: false,
                    error: `Cannot delete category "${cat.name}". It is currently used by ${count} product(s) (${sampleNames}${moreSuffix}). Please reassign or delete these products first.`
                };
            }

            // 3. Safe to delete from operational master (NAS)
            const writeResult = await failoverEngine.executeWrite(
                async client => client.from('make_product_categories').delete().eq('id', catId),
                { table: 'make_product_categories', operation: 'delete', primaryKey: { name: 'id', value: catId } },
                'delete-category'
            );
            if (writeResult.error) throw writeResult.error;
            MakeSearchService.invalidateCache();
            return { success: true };
        } catch (err: any) {
            console.error('[MAKE IPC] make-delete-category error:', err);
            return { success: false, error: err.message || 'Failed to delete category' };
        }
    });

    ipcMain.handle('make-assign-product-attributes', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            if (!canManageCatalog(session)) {
                return { success: false, error: 'Forbidden: Attribute assignment requires Administrator or Manager privileges.' };
            }

            const parsed = AssignProductAttributesSchema.parse(rawPayload);
            const { productId, specIds, sizeIds, colorIds } = parsed;
            await syncProductAttributeLinks(Number(productId), {
                specIds: specIds?.map(Number),
                sizeIds: sizeIds?.map(Number),
                colorIds: colorIds?.map(Number)
            });
            MakeSearchService.invalidateCache();
            return { success: true };
        } catch (err: any) {
            console.error('[MAKE IPC] make-assign-product-attributes error:', err);
            return { success: false, error: err.message || 'Failed to assign product attributes' };
        }
    });

    // ── 18. Native Secure Picker & In-Memory Upload for Invoice Attachments ───
    ipcMain.handle('make-pick-and-upload-invoice-attachment', async (_e, { orderId }: { orderId?: string | number } = {}) => {
        try {
            const session = requireSession();
            if (isAuditorSession(session) || (!canPlaceMakeOrder(session) && !canModifyMakeOrder(session))) {
                return { success: false, error: 'Forbidden: Session lacks permission to upload order invoice attachments.' };
            }
            if (orderId) {
                await assertOrderAccess(orderId, session, { requireWrite: true });
            }
            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('invoice_attachment', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            const subfolder = orderId ? `make-order-files/${orderId}/invoices` : 'make-order-files/invoices';
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                orderId ? { entityType: 'make_orders', entityId: orderId, fieldName: 'invoice_attachment_urls' } : undefined
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { success: false, error: uploadResult.error || 'Failed to upload invoice image' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { success: false, error: 'Failed to establish persistent invoice reference' };
            }

            if (orderId) {
                const { data: order } = await supabase.from('make_orders').select('invoice_attachment_urls').eq('id', orderId).maybeSingle();
                const existing: string[] = Array.isArray(order?.invoice_attachment_urls) ? order.invoice_attachment_urls : [];
                const combined = Array.from(new Set([...existing, persistentRef]));
                await supabase.from('make_orders').update({ invoice_attachment_urls: combined }).eq('id', orderId);
            }

            return {
                success: true,
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status,
                fileName: validation.sanitizedFileName,
                uploadId: uploadResult.uploadId
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-and-upload-invoice-attachment error:', err);
            return { success: false, error: err.message };
        }
    });

    // ── 18.5 Native Secure Picker & In-Memory Upload for Product Blueprint ─────
    ipcMain.handle('make-pick-and-upload-blueprint', async (_e, { productId }: { productId?: string | number } = {}) => {
        try {
            const session = requireSession();
            if (!canManageCatalog(session)) {
                return { success: false, error: 'Forbidden: Only designers and administrators can upload product blueprints.' };
            }
            const focusedWin = BrowserWindow.getFocusedWindow();
            const validation = await MakeCadService.pickAndValidateFile('cad', focusedWin);
            if ('canceled' in validation) {
                return { canceled: true, error: validation.error };
            }

            const subfolder = productId ? `make-catalog/blueprints/${productId}` : 'make-catalog/blueprints';
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                productId ? { entityType: 'make_products', entityId: productId, fieldName: 'blueprint_url' } : undefined
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { success: false, error: uploadResult.error || 'Failed to upload product blueprint' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { success: false, error: 'Failed to establish persistent blueprint reference' };
            }

            if (productId) {
                await supabase.from('make_products').update({ blueprint_url: persistentRef }).eq('id', productId);
            }

            return {
                success: true,
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status,
                fileName: validation.sanitizedFileName,
                uploadId: uploadResult.uploadId
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-and-upload-blueprint error:', err);
            return { success: false, error: err.message };
        }
    });

    ipcMain.handle('make-pick-and-upload-product-drawing', async (_e, { productId }: { productId?: string | number } = {}) => {
        try {
            const session = requireSession();
            if (!canManageCatalog(session)) throw new Error('Forbidden: Only designers and administrators can upload product drawings.');
            const validation = await MakeCadService.pickAndValidateFile('cad', BrowserWindow.getFocusedWindow());
            if ('canceled' in validation) return { canceled: true, error: validation.error };
            const uploadBuffer = await MakeCadService.watermarkProductDrawingPdf(validation.fileBuffer, validation.sanitizedFileName);
            const fieldName = 'product_drawing_url';
            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                uploadBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                productId ? `make-catalog/product-drawings/${productId}` : 'make-catalog/product-drawings',
                productId ? { entityType: 'make_products', entityId: productId, fieldName } : undefined
            );
            if (!uploadResult.success && !uploadResult.isPendingUpload) return { success: false, error: uploadResult.error || 'Product drawing upload failed.' };
            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) return { success: false, error: 'Could not establish a persistent product drawing reference.' };
            if (productId) {
                const write = await failoverEngine.executeWrite(
                    async client => await client.from('make_products').update({ product_drawing_url: persistentRef }).eq('id', productId).select('id').single(),
                    { table: 'make_products', operation: 'update', primaryKey: { name: 'id', value: productId } },
                    'associate-product-drawing'
                );
                if (write.error) throw write.error;
            }
            return { success: true, publicUrl: uploadResult.publicUrl || undefined, durableKey: persistentRef, isPendingUpload: uploadResult.isPendingUpload, status: uploadResult.status, fileName: validation.sanitizedFileName };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-and-upload-product-drawing error:', err);
            return { success: false, error: err.message || 'Product drawing upload failed.' };
        }
    });

    ipcMain.handle('make-upload-invoice-attachment-buffer', async (_e, payload: { fileName: string; fileBase64: string; attachmentType?: 'cad' | 'invoice_attachment'; orderId?: string | number; itemId?: string | number }) => {
        try {
            const session = requireSession();
            if (isAuditorSession(session) || (!canPlaceMakeOrder(session) && !canModifyMakeOrder(session))) {
                return { success: false, error: 'Forbidden: Session lacks permission to upload order attachments.' };
            }
            const { fileName, fileBase64, orderId, itemId, attachmentType } = payload;
            if (orderId) {
                await assertOrderAccess(orderId, session, { requireWrite: true });
            }
            if (!fileBase64 || !fileName) {
                return { success: false, error: 'File content and name are required.' };
            }

            let buffer: Buffer;
            const matches = fileBase64.match(/^data:([A-Za-z-+\/]+);base64,(.+)$/);
            if (matches && matches.length === 3) {
                buffer = Buffer.from(matches[2], 'base64');
            } else {
                buffer = Buffer.from(fileBase64, 'base64');
            }

            const valType = itemId || attachmentType === 'cad' ? 'cad' : 'invoice_attachment';
            const validation = MakeCadService.validateBuffer(buffer, fileName, valType);
            if (!validation.isValid) {
                return { success: false, error: validation.error };
            }

            const subfolder = itemId
                ? `make-order-files/${orderId || 'general'}/items/${itemId}`
                : (orderId ? `make-order-files/${orderId}/invoices` : 'make-order-files/invoices');
            const meta = itemId
                ? { entityType: 'make_order_items', entityId: itemId, fieldName: 'technical_drawing_url' }
                : (orderId ? { entityType: 'make_orders', entityId: orderId, fieldName: 'invoice_attachment_urls' } : undefined);

            const uploadResult = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                subfolder,
                meta
            );

            if (!uploadResult.success && !uploadResult.isPendingUpload) {
                return { success: false, error: uploadResult.error || 'Failed to upload attachment' };
            }

            const persistentRef = uploadResult.durableKey || uploadResult.publicUrl;
            if (!persistentRef) {
                return { success: false, error: 'Failed to establish persistent attachment reference' };
            }

            if (itemId) {
                const { data: item } = await supabase.from('make_order_items').select('pdf_urls, technical_drawing_url').eq('id', itemId).eq('order_id', orderId).maybeSingle();
                const existing: string[] = Array.isArray(item?.pdf_urls) ? item.pdf_urls : [];
                const combined = Array.from(new Set([...existing, persistentRef]));
                await supabase.from('make_order_items').update({
                    pdf_urls: combined,
                    technical_drawing_url: persistentRef
                }).eq('id', itemId).eq('order_id', orderId);
            } else if (orderId) {
                const { data: order } = await supabase.from('make_orders').select('invoice_attachment_urls').eq('id', orderId).maybeSingle();
                const existing: string[] = Array.isArray(order?.invoice_attachment_urls) ? order.invoice_attachment_urls : [];
                const combined = Array.from(new Set([...existing, persistentRef]));
                await supabase.from('make_orders').update({ invoice_attachment_urls: combined }).eq('id', orderId);
            }

            return {
                success: true,
                publicUrl: uploadResult.publicUrl || undefined,
                durableKey: persistentRef,
                isPendingUpload: uploadResult.isPendingUpload,
                status: uploadResult.status,
                fileName: validation.sanitizedFileName,
                uploadId: uploadResult.uploadId
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-upload-invoice-attachment-buffer error:', err);
            return { success: false, error: err.message };
        }
    });

    // ── 22. Customer Autocomplete & Search for Place Order ────────────────────
    ipcMain.handle('make-search-customers', async (_e, rawQuery: string) => {
        try {
            requireSession();
            const trimmed = (rawQuery || '').trim();
            if (!trimmed || trimmed.length < 2) {
                return { success: true, customers: [] };
            }

            // Extract numeric digits for phone and ID searches
            const digits = trimmed.replace(/\D/g, '');
            const isNumeric = /^\d+$/.test(trimmed);

            const qTrimmed = quotePostgrestFilterValue(`%${escapeIlikeTerm(trimmed)}%`);
            const conditions: string[] = [
                `name.ilike.${qTrimmed}`,
                `phone.ilike.${qTrimmed}`,
                `email.ilike.${qTrimmed}`
            ];

            if (digits.length >= 3 && digits !== trimmed) {
                const qDigits = quotePostgrestFilterValue(`%${escapeIlikeTerm(digits)}%`);
                conditions.push(`phone.ilike.${qDigits}`);
            }
            if (isNumeric && Number(trimmed) > 0 && Number(trimmed) < 2147483647) {
                conditions.push(`id.eq.${Number(trimmed)}`);
            }

            const orFilter = conditions.join(',');
            const { data, error } = await supabase
                .from('billing_customers')
                .select('id, name, phone, email, address, company')
                .or(orFilter)
                .order('name')
                .limit(15);

            if (error) {
                console.error('[MAKE IPC] make-search-customers database error:', error);
                return { success: false, error: error.message, customers: [] };
            }

            const decrypted = decryptRows(data || []);
            return {
                success: true,
                customers: decrypted.map(c => ({
                    id: c.id,
                    name: c.name || '',
                    phone: c.phone || null,
                    email: c.email || null,
                    address: c.address || null,
                    company: c.company || null
                }))
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-search-customers error:', err);
            return { success: false, error: err.message, customers: [] };
        }
    });

    // ── 23. Customer Authoritative Details for Place Order ────────────────────
    ipcMain.handle('make-get-customer-details', async (_e, customerId: number | string) => {
        try {
            requireSession();
            const cId = Number(customerId);
            if (!cId || isNaN(cId)) {
                return { success: false, error: 'Invalid customer ID' };
            }

            const { data: customer, error: custError } = await supabase
                .from('billing_customers')
                .select('id, name, phone, email, address, company')
                .eq('id', cId)
                .maybeSingle();

            if (custError) {
                console.error('[MAKE IPC] make-get-customer-details error:', custError);
                return { success: false, error: custError.message };
            }
            if (!customer) {
                return { success: false, error: 'Customer not found' };
            }

            const decrypted = decryptObject(customer);

            // Optionally look up most recent make_orders delivery record for this customer
            let recentDelivery: any = null;
            try {
                const { data: latestOrder } = await supabase
                    .from('make_orders')
                    .select('delivery_address, location_landmark, receiver_name, receiver_phone')
                    .eq('customer_id', cId)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (latestOrder) {
                    recentDelivery = latestOrder;
                }
            } catch (e) {
                console.warn('[MAKE IPC] Optional recent delivery lookup failed:', e);
            }

            return {
                success: true,
                customer: {
                    id: decrypted.id,
                    name: decrypted.name || '',
                    phone: decrypted.phone || null,
                    email: decrypted.email || null,
                    address: decrypted.address || null,
                    company: decrypted.company || null,
                    delivery_address: recentDelivery?.delivery_address || decrypted.address || null,
                    location_landmark: recentDelivery?.location_landmark || null,
                    receiver_name: recentDelivery?.receiver_name || decrypted.name || null,
                    receiver_phone: recentDelivery?.receiver_phone || decrypted.phone || null
                }
            };
        } catch (err: any) {
            console.error('[MAKE IPC] make-get-customer-details error:', err);
            return { success: false, error: err.message };
        }
    });

    // ── 22. Production Hold Approval & Order Payment Handlers ─────────────────
    ipcMain.handle('make-request-production-approval', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            const payload = RequestProductionApprovalSchema.parse(rawPayload);
            return await MakeOrderService.requestProductionApproval(
                payload.order_id,
                payload.notes,
                session
            );
        } catch (err: any) {
            console.error('[MAKE IPC] make-request-production-approval error:', err);
            return { success: false, error: err.message || 'Failed to request production approval.' };
        }
    });

    ipcMain.handle('make-decide-production-approval', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            const payload = DecideProductionApprovalSchema.parse(rawPayload);
            return await MakeOrderService.decideProductionApproval(
                payload.order_id,
                payload.decision,
                payload.notes,
                session
            );
        } catch (err: any) {
            console.error('[MAKE IPC] make-decide-production-approval error:', err);
            return { success: false, error: err.message || 'Failed to record approval decision.' };
        }
    });

    ipcMain.handle('make-record-order-payment', async (_e, rawPayload: any) => {
        try {
            const session = requireSession();
            if (!canRecordMakePayment(session)) {
                return { success: false, error: 'Forbidden: You cannot record MAKE order payments.' };
            }
            const payload = RecordOrderPaymentSchema.parse(rawPayload);
            return await MakeOrderService.recordOrderPayment({
                orderId: payload.order_id,
                amount: payload.amount,
                paymentMethod: payload.payment_method,
                reference: payload.reference,
                notes: payload.notes,
                attachmentUrl: payload.attachment_url,
                attachmentName: payload.attachment_name,
                idempotencyKey: payload.idempotency_key,
                actorSession: session
            } as any);
        } catch (err: any) {
            console.error('[MAKE IPC] make-record-order-payment error:', err);
            return { success: false, error: err.message || 'Failed to record order payment.' };
        }
    });

    ipcMain.handle('make-get-order-payments', async (_e, orderId: number | string) => {
        try {
            const session = requireSession();
            await assertOrderAccess(orderId, session);
            if (!canViewSalePriceSession(session)) {
                return { success: false, error: 'Forbidden: You cannot view order payment ledgers.' };
            }
            const numId = Number(orderId);
            if (!numId || isNaN(numId)) {
                return { success: false, error: 'Invalid order ID.' };
            }
            return await MakeOrderService.getOrderPayments(numId);
        } catch (err: any) {
            console.error('[MAKE IPC] make-get-order-payments error:', err);
            return { success: false, error: err.message || 'Failed to get order payments.' };
        }
    });

    // ── Custom furniture costing requests ───────────────────────────────────
    const requestRole = (session: UserSession) => (session.role || '').toLowerCase().trim();
    const isCostingRequester = (session: UserSession) => ['salesperson', 'salesman', 'sales'].includes(requestRole(session));
    const isFactoryRole = (session: UserSession) => ['factory_manager', 'factory manager', 'factory'].includes(requestRole(session));

    ipcMain.handle('make-create-costing-request', async (event, payload: any) => {
        try {
            const session = requireSession();
            if (!canCreateCostingRequest(session)) throw new Error('Forbidden: your user group cannot create costing requests.');
            if (!Array.isArray(payload?.items) || payload.items.length < 1 || payload.items.length > 50) {
                return { success: false, error: 'Add between 1 and 50 furniture items.' };
            }
            const itemsWithFiles = payload.items.map((item: any) => ({
                item_name: String(item?.item_name || '').trim().slice(0, 255),
                quantity: Number(item?.quantity),
                remarks: String(item?.remarks || '').trim().slice(0, 5000) || null,
                files: Array.isArray(item?.files) ? item.files : []
            }));
            const items = itemsWithFiles.map(({ files: _files, ...item }: any) => item);
            if (items.some((item: any) => !item.item_name || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
                return { success: false, error: 'Each item needs a name and quantity greater than zero.' };
            }
            const requestFiles = Array.isArray(payload?.request_files) ? payload.request_files : [];
            const allFiles = [...requestFiles, ...itemsWithFiles.flatMap((item: any) => item.files)];
            const totalFileBytes = allFiles.reduce((total: number, file: any) => total + (Number(file?.buffer?.byteLength ?? file?.buffer?.length) || 0), 0);
            if (totalFileBytes > 50 * 1024 * 1024) return { success: false, error: 'Reference files must total 50 MB or less per request.' };
            const uploadOperationId = String(payload?.uploadOperationId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 100);
            let completedBytes = 0;
            const reportProgress = (fileName: string, phase = 'uploading') => {
                if (!uploadOperationId || event.sender.isDestroyed()) return;
                event.sender.send('make-upload-progress', { operationId: uploadOperationId, fileName, phase, uploadedBytes: completedBytes, totalBytes: totalFileBytes, percent: totalFileBytes ? Math.min(100, Math.floor(completedBytes / totalFileBytes * 100)) : 100 });
            };
            const requesterName = String(session.fullName || session.username || 'MAKE user').slice(0, 255);
            const insert = await failoverEngine.executeWrite(
                async client => await client.from('make_costing_requests').insert({
                    requested_by: session.userId || null,
                    requester_name: requesterName,
                    customer_name: String(payload.customer_name || '').trim().slice(0, 255) || null,
                    customer_phone: String(payload.customer_phone || '').trim().slice(0, 50) || null,
                    remarks: String(payload.remarks || '').trim().slice(0, 5000) || null,
                    file_urls: [], status: 'submitted'
                }).select().single(),
                { table: 'make_costing_requests', operation: 'insert' }, 'create-costing-request'
            );
            if (insert.error || !insert.data) throw insert.error || new Error('Request could not be created.');
            const request = insert.data as any;
            const numbered = await failoverEngine.executeWrite(
                async client => await client.from('make_costing_requests').update({ request_number: `RQ-${String(request.id).padStart(6, '0')}` }).eq('id', request.id).select().single(),
                { table: 'make_costing_requests', operation: 'update', primaryKey: { name: 'id', value: request.id } }, 'number-costing-request'
            );
            const itemRows = items.map((item: any) => ({ ...item, request_id: request.id }));
            const itemInsert = await failoverEngine.executeWrite(
                async client => await client.from('make_costing_request_items').insert(itemRows).select(),
                { table: 'make_costing_request_items', operation: 'insert' }, 'create-costing-request-items'
            );
            if (itemInsert.error || !itemInsert.data) {
                await failoverEngine.executeWrite(async client => await client.from('make_costing_requests').delete().eq('id', request.id), { table: 'make_costing_requests', operation: 'delete' }, 'rollback-empty-costing-request');
                throw itemInsert.error || new Error('Request item rows were not saved.');
            }
            const attachmentWarnings: string[] = [];
            const uploadFile = async (file: any, entityType: 'make_costing_requests' | 'make_costing_request_items', entityId: number) => {
                const name = String(file?.name || 'attachment').slice(0, 255);
                try {
                    const rawBuffer = file?.buffer;
                    const buffer = Buffer.isBuffer(rawBuffer) ? rawBuffer : ArrayBuffer.isView(rawBuffer) ? Buffer.from(rawBuffer.buffer, rawBuffer.byteOffset, rawBuffer.byteLength) : rawBuffer instanceof ArrayBuffer ? Buffer.from(rawBuffer) : Buffer.alloc(0);
                    if (!buffer.length) throw new Error('Selected file is empty or could not be read.');
                    const validation = MakeCadService.validateBuffer(buffer, name, 'cad');
                    if (!validation.isValid) throw new Error(validation.error || 'File failed validation.');
                    const uploaded = await MakeCadService.uploadValidatedBuffer(validation.fileBuffer, validation.sanitizedFileName, validation.mimeType || String(file?.mimeType || 'application/octet-stream'), `make-order-files/requestions/${request.id}/${entityType === 'make_costing_request_items' ? entityId : 'request'}`, { entityType, entityId, fieldName: 'file_urls' });
                    const ref = uploaded.durableKey || uploaded.publicUrl;
                    if ((!uploaded.success && !uploaded.isPendingUpload) || !ref) throw new Error(uploaded.error || 'File upload failed.');
                    completedBytes += buffer.length;
                    reportProgress(name);
                    return ref;
                } catch (err: any) {
                    attachmentWarnings.push(`${name}: ${err.message || 'upload failed'}`);
                    return null;
                }
            };
            const uploadAndAssociateFiles = async (files: any[], entityType: 'make_costing_requests' | 'make_costing_request_items', entityId: number) => {
                const refs: string[] = [];
                for (let start = 0; start < files.length; start += 3) {
                    const batch = await Promise.all(files.slice(start, start + 3).map(file => uploadFile(file, entityType, entityId)));
                    refs.push(...batch.filter((ref): ref is string => !!ref));
                }
                if (refs.length) {
                    const write = await failoverEngine.executeWrite(async client => await client.from(entityType).update({ file_urls: refs, updated_at: new Date().toISOString() }).eq('id', entityId), { table: entityType, operation: 'update', primaryKey: { name: 'id', value: entityId } }, 'attach-costing-request-create-files');
                    if (write.error) throw write.error;
                }
            };
            await uploadAndAssociateFiles(requestFiles, 'make_costing_requests', Number(request.id));
            const insertedItems: any[] = itemInsert.data as any[];
            for (let index = 0; index < itemsWithFiles.length; index++) {
                const row = insertedItems[index];
                if (!row) continue;
                await uploadAndAssociateFiles(itemsWithFiles[index].files, 'make_costing_request_items', Number(row.id));
            }
            reportProgress('', attachmentWarnings.length ? 'completed_with_errors' : 'complete');
            return { success: true, request: numbered.data || { ...request, request_number: `RQ-${String(request.id).padStart(6, '0')}` }, items: itemInsert.data, warning: attachmentWarnings.length ? attachmentWarnings.join('; ') : undefined };
        } catch (err: any) {
            console.error('[MAKE IPC] make-create-costing-request error:', err);
            return { success: false, error: err.message || 'Failed to submit costing request.' };
        }
    });

    ipcMain.handle('make-get-costing-requests', async () => {
        try {
            const session = requireSession();
            if (!canReadCostingRequests(session)) throw new Error('Forbidden: your user group cannot read costing requests.');
            const designer = canPriceCostingRequest(session);
            const factory = isFactoryRole(session);
            const role = (session.role || '').toLowerCase().trim();
            const isAdmin = ['admin', 'superadmin', 'manager'].includes(role);
            const readAllOverride = permissionOverride(session, 'read_all_make_costing_requests');
            const canReadAll = isAdmin || (readAllOverride !== undefined ? readAllOverride : designer || factory);
            const { data: requests, error } = await executeMakeRead(async client => {
                let query: any = client.from('make_costing_requests').select('*');
                if (!canReadAll && session.userId) query = query.eq('requested_by', session.userId);
                return await query.order('created_at', { ascending: false });
            }, 'get-costing-requests');
            if (error) throw error;
            const requestRows: any[] = Array.isArray(requests) ? requests as any[] : [];
            const ids = requestRows.map((row: any) => row.id);
            if (!ids.length) return [];
            const { data: items, error: itemsError } = await executeMakeRead(async client => await client.from('make_costing_request_items').select('*').in('request_id', ids).order('id'), 'get-costing-request-items');
            if (itemsError) throw itemsError;
            const itemRows: any[] = Array.isArray(items) ? items as any[] : [];
            const admin = isAdmin;
            const costOverride = permissionOverride(session, 'view_product_cost_price');
            const saleOverride = permissionOverride(session, 'view_product_sale_price');
            const blueprintOverride = permissionOverride(session, 'view_product_blueprint');
            const drawingOverride = permissionOverride(session, 'view_product_drawing');
            const canSeeCost = admin || (costOverride !== undefined ? costOverride : designer || factory);
            const canSeeSale = !factory && (admin || (saleOverride !== undefined ? saleOverride : designer || isCostingRequester(session)));
            const result = requestRows.map((request: any) => ({
                ...request,
                items: itemRows.filter((item: any) => String(item.request_id) === String(request.id)).map((item: any) => {
                    const safe = { ...item };
                    if (!canSeeCost) delete safe.cost_price;
                    if (!canSeeSale) delete safe.sale_price;
                    if (!(admin || (blueprintOverride !== undefined ? blueprintOverride : designer || factory))) delete safe.blueprint_url;
                    if (factory || !(admin || (drawingOverride !== undefined ? drawingOverride : designer || isCostingRequester(session)))) delete safe.product_drawing_url;
                    return safe;
                })
            }));
            return factory
                ? result.map((request: any) => ({ ...request, items: request.items.filter((item: any) => item.status === 'priced' || item.status === 'ordered') })).filter((request: any) => request.items.length > 0)
                : result;
        } catch (err: any) {
            console.error('[MAKE IPC] make-get-costing-requests error:', err);
            return { error: err.message || 'Failed to load costing requests.' };
        }
    });

    ipcMain.handle('make-upload-costing-request-file', async (_e, payload: { requestId: number }) => {
        try {
            const session = requireSession();
            const requestId = Number(payload?.requestId);
            if (!Number.isInteger(requestId) || requestId < 1) throw new Error('Invalid request ID.');
            const { data: request, error } = await executeMakeRead(async client => await client.from('make_costing_requests').select('id,requested_by,file_urls').eq('id', requestId).maybeSingle(), 'get-costing-request-for-upload');
            if (error || !request) throw error || new Error('Request not found.');
            if (Number((request as any).requested_by) !== Number(session.userId) && !canManageCatalog(session)) throw new Error('Forbidden: You cannot attach files to this request.');
            const validation = await MakeCadService.pickAndValidateFile('cad', BrowserWindow.getFocusedWindow());
            if ('canceled' in validation) return { canceled: true };
            const uploaded = await MakeCadService.uploadValidatedBuffer(validation.fileBuffer, validation.sanitizedFileName, validation.mimeType, `make-order-files/requestions/${requestId}`, { entityType: 'make_costing_requests', entityId: requestId, fieldName: 'file_urls' });
            const durableRef = uploaded.durableKey || uploaded.publicUrl;
            if ((!uploaded.success && !uploaded.isPendingUpload) || !durableRef) throw new Error(uploaded.error || 'File upload failed.');
            const refs = Array.from(new Set([...(Array.isArray((request as any).file_urls) ? (request as any).file_urls : []), durableRef]));
            const write = await failoverEngine.executeWrite(async client => await client.from('make_costing_requests').update({ file_urls: refs, updated_at: new Date().toISOString() }).eq('id', requestId), { table: 'make_costing_requests', operation: 'update', primaryKey: { name: 'id', value: requestId } }, 'attach-costing-request-file');
            if (write.error) throw write.error;
            return { success: true, file: { ref: durableRef, name: validation.sanitizedFileName }, pending: !!uploaded.isPendingUpload };
        } catch (err: any) {
            console.error('[MAKE IPC] make-upload-costing-request-file error:', err);
            return { success: false, error: err.message || 'Failed to upload request file.' };
        }
    });

    ipcMain.handle('make-upload-costing-request-item-file', async (_e, payload: { requestId: number; itemId: number }) => {
        try {
            const session = requireSession();
            const requestId = Number(payload?.requestId), itemId = Number(payload?.itemId);
            if (!Number.isInteger(requestId) || requestId < 1 || !Number.isInteger(itemId) || itemId < 1) throw new Error('Invalid request item.');
            const { data: item, error } = await executeMakeRead(async client => await client.from('make_costing_request_items').select('id,request_id,file_urls,request:make_costing_requests!inner(requested_by)').eq('id', itemId).eq('request_id', requestId).maybeSingle(), 'get-costing-item-for-file-upload');
            if (error || !item) throw error || new Error('Request item not found.');
            const request = Array.isArray((item as any).request) ? (item as any).request[0] : (item as any).request;
            if (Number(request?.requested_by) !== Number(session.userId) && !canManageCatalog(session)) throw new Error('Forbidden: You cannot attach files to this request item.');
            const validation = await MakeCadService.pickAndValidateFile('cad', BrowserWindow.getFocusedWindow());
            if ('canceled' in validation) return { canceled: true };
            const uploaded = await MakeCadService.uploadValidatedBuffer(validation.fileBuffer, validation.sanitizedFileName, validation.mimeType, `make-order-files/requestions/${requestId}/${itemId}`, { entityType: 'make_costing_request_items', entityId: itemId, fieldName: 'file_urls' });
            const durableRef = uploaded.durableKey || uploaded.publicUrl;
            if ((!uploaded.success && !uploaded.isPendingUpload) || !durableRef) throw new Error(uploaded.error || 'File upload failed.');
            const refs = Array.from(new Set([...(Array.isArray((item as any).file_urls) ? (item as any).file_urls : []), durableRef]));
            const write = await failoverEngine.executeWrite(async client => await client.from('make_costing_request_items').update({ file_urls: refs, updated_at: new Date().toISOString() }).eq('id', itemId), { table: 'make_costing_request_items', operation: 'update', primaryKey: { name: 'id', value: itemId } }, 'attach-costing-request-item-file');
            if (write.error) throw write.error;
            return { success: true, file: { ref: durableRef, name: validation.sanitizedFileName }, pending: !!uploaded.isPendingUpload };
        } catch (err: any) {
            console.error('[MAKE IPC] make-upload-costing-request-item-file error:', err);
            return { success: false, error: err.message || 'Failed to upload request item file.' };
        }
    });

    ipcMain.handle('make-remove-costing-request-attachment', async (_e, payload: { requestId: number; itemId?: number; fileRef: string; fieldName?: string }) => {
        try {
            const session = requireSession();
            const requestId = Number(payload?.requestId);
            const itemId = payload?.itemId == null ? null : Number(payload.itemId);
            const fileRef = String(payload?.fileRef || '').trim();
            const fieldName = String(payload?.fieldName || 'file_urls');
            if (!Number.isInteger(requestId) || requestId < 1 || !fileRef) throw new Error('Invalid request attachment.');
            if (!['file_urls', 'product_image', 'blueprint_url', 'product_drawing_url'].includes(fieldName)) throw new Error('Unsupported request attachment field.');

            const { data: request, error: requestError } = await executeMakeRead(async client =>
                await client.from('make_costing_requests').select('id,requested_by').eq('id', requestId).maybeSingle(),
            'validate-costing-attachment-owner');
            if (requestError || !request) throw requestError || new Error('Costing request not found.');
            const isOwner = Number(request.requested_by) === Number(session.userId);
            if (!isOwner && !canPriceCostingRequest(session)) throw new Error('Forbidden: only the request owner or designer can remove costing files.');

            const table = itemId ? 'make_costing_request_items' : 'make_costing_requests';
            let currentRow: any;
            if (itemId) {
                if (!Number.isInteger(itemId) || itemId < 1) throw new Error('Invalid request item.');
                const result = await executeMakeRead(async client => await client.from(table)
                    .select(`id,request_id,product_id,${fieldName}`).eq('id', itemId).eq('request_id', requestId).maybeSingle(), 'load-costing-item-attachment');
                if (result.error || !result.data) throw result.error || new Error('Costing request item not found.');
                currentRow = result.data;
            } else {
                if (fieldName !== 'file_urls') throw new Error('Product drawing fields must be attached to an item.');
                const result = await executeMakeRead(async client => await client.from(table)
                    .select(`id,${fieldName}`).eq('id', requestId).maybeSingle(), 'load-costing-request-attachment');
                if (result.error || !result.data) throw result.error || new Error('Costing request not found.');
                currentRow = result.data;
            }

            let nextValue: any;
            if (fieldName === 'file_urls') {
                const refs = Array.isArray(currentRow.file_urls) ? currentRow.file_urls : [];
                if (!refs.includes(fileRef)) throw new Error('The selected file is no longer attached to this request. Refresh and try again.');
                nextValue = refs.filter((ref: string) => ref !== fileRef);
            } else {
                if (String(currentRow[fieldName] || '') !== fileRef) throw new Error('The selected file is no longer attached to this item. Refresh and try again.');
                nextValue = null;
            }
            const write = await failoverEngine.executeWrite(async client => await client.from(table)
                .update({ [fieldName]: nextValue, updated_at: new Date().toISOString() }).eq('id', currentRow.id).select('id'),
            { table, operation: 'update', primaryKey: { name: 'id', value: currentRow.id } }, 'remove-costing-request-attachment');
            if (write.error) throw write.error;
            if (itemId && currentRow.product_id && fieldName !== 'file_urls') {
                const productField = fieldName === 'product_image' ? 'main_image' : fieldName;
                const productWrite = await failoverEngine.executeWrite(async client => await client.from('make_products')
                    .update({ [productField]: null, updated_at: new Date().toISOString() }).eq('id', currentRow.product_id).select('id'),
                { table: 'make_products', operation: 'update', primaryKey: { name: 'id', value: currentRow.product_id } }, 'remove-requestion-product-asset');
                if (productWrite.error) throw productWrite.error;
            }
            return { success: true };
        } catch (err: any) {
            console.error('[MAKE IPC] make-remove-costing-request-attachment error:', err);
            return { success: false, error: err.message || 'Could not remove the costing file.' };
        }
    });

    ipcMain.handle('make-delete-costing-request', async (_e, payload: { requestId: number }) => {
        try {
            const session = requireSession();
            if (!canDeleteCostingRequest(session)) throw new Error('Forbidden: your user group cannot delete costing requests.');
            const requestId = Number(payload?.requestId);
            if (!Number.isInteger(requestId) || requestId < 1) throw new Error('Invalid request ID.');
            const result = await failoverEngine.executeWrite(async client => await client.from('make_costing_requests').delete().eq('id', requestId).select('id'), { table: 'make_costing_requests', operation: 'delete', primaryKey: { name: 'id', value: requestId } }, 'delete-costing-request');
            if (result.error) throw result.error;
            if (!result.data?.length) throw new Error('Requestion not found or could not be deleted.');
            MakeSearchService.invalidateCache();
            return { success: true };
        } catch (err: any) {
            console.error('[MAKE IPC] make-delete-costing-request error:', err);
            return { success: false, error: err.message || 'Failed to delete requestion.' };
        }
    });

    ipcMain.handle('make-pick-costing-product-asset', async (_e, payload: { kind: 'image' | 'blueprint' | 'product_drawing'; requestId: number; itemId: number }) => {
        try {
            const session = requireSession();
            if (!canPriceCostingRequest(session)) throw new Error('Forbidden: your user group cannot prepare costing products.');
            const kind = payload?.kind;
            if (kind !== 'image' && kind !== 'blueprint' && kind !== 'product_drawing') throw new Error('Unsupported product asset.');
            const itemId = Number(payload.itemId);
            const requestId = Number(payload.requestId);
            if (!Number.isInteger(itemId) || itemId < 1 || !Number.isInteger(requestId) || requestId < 1) throw new Error('Invalid request item.');
            const { data: requestItem, error: requestItemError } = await executeMakeRead(async client => await client.from('make_costing_request_items').select('id').eq('id', itemId).eq('request_id', requestId).maybeSingle(), 'validate-costing-request-asset-owner');
            if (requestItemError || !requestItem) throw requestItemError || new Error('Request item not found.');
            const validation = await MakeCadService.pickAndValidateFile(kind === 'image' ? 'photo' : 'cad', BrowserWindow.getFocusedWindow());
            if ('canceled' in validation) return { canceled: true };
            const uploadBuffer = kind === 'product_drawing' ? await MakeCadService.watermarkProductDrawingPdf(validation.fileBuffer, validation.sanitizedFileName) : validation.fileBuffer;
            const fieldName = kind === 'image' ? 'product_image' : kind === 'blueprint' ? 'blueprint_url' : 'product_drawing_url';
            const uploaded = await MakeCadService.uploadValidatedBuffer(uploadBuffer, validation.sanitizedFileName, validation.mimeType, `make-catalog/requestions/${requestId}/${itemId}/${kind}`, { entityType: 'make_costing_request_items', entityId: itemId, fieldName });
            const ref = uploaded.durableKey || uploaded.publicUrl;
            if ((!uploaded.success && !uploaded.isPendingUpload) || !ref) throw new Error(uploaded.error || 'Asset upload failed.');
            return { success: true, ref, fileName: validation.sanitizedFileName, pending: !!uploaded.isPendingUpload };
        } catch (err: any) {
            console.error('[MAKE IPC] make-pick-costing-product-asset error:', err);
            return { success: false, error: err.message || 'Failed to upload product asset.' };
        }
    });

    ipcMain.handle('make-complete-costing-request-item', async (_e, payload: any) => {
        try {
            const session = requireSession();
            if (!canPriceCostingRequest(session)) throw new Error('Forbidden: your user group cannot price costing requests.');
            const itemId = Number(payload?.itemId);
            const costRaw = payload?.cost_price;
            const saleRaw = payload?.sale_price;
            const cost = Number(costRaw);
            const sale = Number(saleRaw);
            const productName = String(payload?.product_name || '').trim().slice(0, 255);
            const productCode = String(payload?.product_code || '').trim().slice(0, 100);
            const blueprint = String(payload?.blueprint_url || '').trim();
            const productDrawing = String(payload?.product_drawing_url || '').trim();
            const image = String(payload?.product_image || '').trim();
            const normalizeList = (value: unknown) => Array.isArray(value) ? [...new Set(value.map(v => String(v || '').trim()).filter(Boolean))].slice(0, 30) : [];
            const requestedSpecifications = normalizeList(payload?.specifications);
            const requestedSizes = normalizeList(payload?.sizes);
            const requestedColors = normalizeList(payload?.colors);
            const categoryProvided = Object.prototype.hasOwnProperty.call(payload || {}, 'category_id');
            const maxDiscountType = payload?.max_discount_type === 'amount' ? 'amount' : 'percent';
            const maxDiscountValue = payload?.max_discount_value == null || payload?.max_discount_value === '' ? null : Number(payload.max_discount_value);
            if (!Number.isInteger(itemId) || itemId < 1 || !productName || !productCode || costRaw == null || String(costRaw).trim() === '' || !Number.isFinite(cost) || cost < 0 || saleRaw == null || String(saleRaw).trim() === '' || !Number.isFinite(sale) || sale < 0) {
                throw new Error('Enter product name, product code, and valid cost and sale prices. Product image and blueprint are optional.');
            }
            if (maxDiscountValue !== null && (!Number.isFinite(maxDiscountValue) || maxDiscountValue < 0 || (maxDiscountType === 'percent' && maxDiscountValue > 100) || (maxDiscountType === 'amount' && maxDiscountValue > sale))) {
                throw new Error(maxDiscountType === 'percent' ? 'Maximum discount must be between 0 and 100%.' : 'Maximum discount cannot exceed the sale price.');
            }
            const { data: item, error: itemErr } = await executeMakeRead(async client => await client.from('make_costing_request_items').select('*,request:make_costing_requests!inner(id,request_number,requested_by,requester_name,status)').eq('id', itemId).maybeSingle(), 'get-costing-request-item-for-pricing');
            if (itemErr || !item) throw itemErr || new Error('Request item not found.');
            const itemRow: any = item;
            const request = Array.isArray(itemRow.request) ? itemRow.request[0] : itemRow.request;
            const comparablePrice = (value: unknown) => value === undefined || value === null || value === '' ? null : Number(value);
            if (!canEditCostPriceSession(session) && comparablePrice(cost) !== comparablePrice(itemRow.cost_price)) {
                throw new Error('Your user group cannot set or change costing request cost prices.');
            }
            if (!canEditSalePriceSession(session) && comparablePrice(sale) !== comparablePrice(itemRow.sale_price)) {
                throw new Error('Your user group cannot set or change costing request sale prices.');
            }
            const categoryId = categoryProvided
                ? (payload.category_id == null || payload.category_id === '' ? null : Number(payload.category_id))
                : (Number(itemRow.category_id) || null);
            if (categoryId !== null && (!Number.isInteger(categoryId) || categoryId < 1)) throw new Error('Choose a valid global product category.');
            let categoryName: string | null = null;
            if (categoryId !== null) {
                const { data: category, error: categoryError } = await executeMakeRead(async client => await client.from('make_product_categories').select('id,name,is_active').eq('id', categoryId).maybeSingle(), 'validate-costing-category');
                if (categoryError || !category || category.is_active === false) throw categoryError || new Error('The selected global category is unavailable. Refresh the options and try again.');
                categoryName = String(category.name || '').trim();
                if (!categoryName) throw new Error('The selected global category does not have a name.');
            }
            const validateGlobalAttributeValues = async (table: string, column: string, values: string[], operation: string) => {
                if (!values.length) return [] as any[];
                const { data, error } = await executeMakeRead(async client => await client.from(table).select('*').is('product_id', null).in(column, values), operation);
                if (error) throw error;
                const activeRows = (data || []).filter((row: any) => row.is_active !== false);
                const rowsByValue = new Map(activeRows.map((row: any) => [String(row[column] || '').trim(), row]));
                if (values.some(value => !rowsByValue.has(value))) throw new Error(`Choose ${column.replace('_', ' ')} values from the active global attributes.`);
                return values.map(value => rowsByValue.get(value));
            };
            const globalSpecifications = await validateGlobalAttributeValues('make_product_specifications', 'spec_name', requestedSpecifications, 'validate-costing-global-specifications');
            const globalSizes = await validateGlobalAttributeValues('make_product_sizes', 'size_label', requestedSizes, 'validate-costing-global-sizes');
            const globalColors = await validateGlobalAttributeValues('make_product_colors', 'color_name', requestedColors, 'validate-costing-global-colors');
            const specifications = globalSpecifications.map((row: any) => String(row.spec_name));
            const sizes = globalSizes.map((row: any) => String(row.size_label));
            const colors = globalColors.map((row: any) => String(row.color_name));
            if (!itemRow.product_id) {
                const { data: existingProduct } = await executeMakeRead(async client => await client.from('make_products').select('id').eq('requestion_item_id', itemId).maybeSingle(), 'find-existing-requestion-product');
                if ((existingProduct as any)?.id) itemRow.product_id = (existingProduct as any).id;
            }
            if (itemRow.product_id) {
                const productUpdate: any = { product_code: productCode, product_name: productName, cost_price: cost, sale_price: sale, max_discount_type: maxDiscountType, max_discount_value: maxDiscountValue, main_image: image || null, blueprint_url: blueprint || null, product_drawing_url: productDrawing || null, updated_at: new Date().toISOString() };
                if (categoryProvided || categoryId) { productUpdate.category_id = categoryId; productUpdate.category = categoryName; }
                const updateProduct = await failoverEngine.executeWrite(async client => await client.from('make_products').update(productUpdate).eq('id', itemRow.product_id).select().single(), { table: 'make_products', operation: 'update', primaryKey: { name: 'id', value: itemRow.product_id } }, 'update-requestion-product');
                if (updateProduct.error) throw updateProduct.error;
            } else {
                const productPayload: any = { product_code: productCode, product_name: productName, description: `Created from costing request ${request.request_number || request.id}`, main_image: image || null, blueprint_url: blueprint || null, product_drawing_url: productDrawing || null, cost_price: cost, sale_price: sale, max_discount_type: maxDiscountType, max_discount_value: maxDiscountValue, is_active: true, requestion_item_id: itemId, created_by: session.fullName || session.username };
                if (categoryId) { productPayload.category_id = categoryId; productPayload.category = categoryName; }
                const product = await failoverEngine.executeWrite(async client => await client.from('make_products').insert(productPayload).select().single(), { table: 'make_products', operation: 'insert' }, 'create-requestion-catalog-product');
                if (product.error || !product.data) throw product.error || new Error('Product could not be added to the catalog.');
                itemRow.product_id = (product.data as any).id;
            }
            const productId = Number(itemRow.product_id);
            const replaceProductAttributes = async (table: string, rows: any[], operation: string) => {
                const deletion = await failoverEngine.executeWrite(async client => await client.from(table).delete().eq('product_id', productId), { table, operation: 'delete', primaryKey: { name: 'product_id', value: productId } }, `${operation}-clear`);
                if (deletion.error) throw deletion.error;
                if (!rows.length) return;
                const insertion = await failoverEngine.executeWrite(async client => await client.from(table).insert(rows), { table, operation: 'insert', data: rows }, operation);
                if (insertion.error) throw insertion.error;
            };
            await replaceProductAttributes('make_product_specifications', globalSpecifications.map((row: any, index: number) => ({ product_id: productId, spec_code: `${productCode}-S${index + 1}`, spec_name: row.spec_name, spec_details: row.spec_details || null, image_url: row.image_url || null, is_active: true })), 'save-requestion-specifications');
            await replaceProductAttributes('make_product_sizes', globalSizes.map((row: any) => ({ product_id: productId, size_label: row.size_label, length: row.length ?? null, width: row.width ?? null, height: row.height ?? null, diameter: row.diameter ?? null, unit: row.unit || 'mm', is_active: true })), 'save-requestion-sizes');
            await replaceProductAttributes('make_product_colors', globalColors.map((row: any) => ({ product_id: productId, spec_id: row.spec_id ?? null, color_name: row.color_name, color_code: row.color_code || null, image_url: row.image_url || null, is_active: true })), 'save-requestion-colors');
            await syncProductAttributeLinks(productId, {
                categoryIds: categoryProvided ? (categoryId ? [categoryId] : []) : undefined,
                specIds: globalSpecifications.map((row: any) => Number(row.id)),
                sizeIds: globalSizes.map((row: any) => Number(row.id)),
                colorIds: globalColors.map((row: any) => Number(row.id))
            });
            const itemUpdatePayload: any = { product_name: productName, product_code: productCode, cost_price: cost, sale_price: sale, blueprint_url: blueprint || null, product_drawing_url: productDrawing || null, product_image: image || null, product_id: itemRow.product_id, specifications, sizes, colors, max_discount_type: maxDiscountType, max_discount_value: maxDiscountValue, status: 'priced', designer_notes: String(payload?.designer_notes || '').trim().slice(0, 5000) || null, updated_at: new Date().toISOString() };
            if (categoryProvided || categoryId) itemUpdatePayload.category_id = categoryId;
            const itemUpdate = await failoverEngine.executeWrite(async client => await client.from('make_costing_request_items').update(itemUpdatePayload).eq('id', itemId).select().single(), { table: 'make_costing_request_items', operation: 'update', primaryKey: { name: 'id', value: itemId } }, 'complete-costing-request-item');
            if (itemUpdate.error) throw itemUpdate.error;
            const { data: siblingItems } = await executeMakeRead(async client => await client.from('make_costing_request_items').select('status').eq('request_id', request.id), 'check-costing-request-items');
            const allPriced = (siblingItems || []).every((row: any) => row.status === 'priced' || row.status === 'ordered');
            await failoverEngine.executeWrite(async client => await client.from('make_costing_requests').update({ status: allPriced ? 'priced' : 'in_progress', updated_at: new Date().toISOString() }).eq('id', request.id), { table: 'make_costing_requests', operation: 'update', primaryKey: { name: 'id', value: request.id } }, 'refresh-costing-request-status');
            if (request.requested_by) {
                const notificationWrite = await failoverEngine.executeWrite(async client => await client.from('notifications').insert({ title: `Costing complete: ${itemRow.item_name}`, message: `Your custom furniture request ${request.request_number || request.id} has been priced and is available in MAKE Requestion.`, recipient_id: request.requested_by }), { table: 'notifications', operation: 'insert' }, 'notify-costing-requester');
                const notificationErr = notificationWrite.error;
                if (notificationErr) console.warn('[MAKE] Could not create costing notification:', notificationErr.message);
            }
            MakeSearchService.invalidateCache();
            return { success: true, item: itemUpdate.data };
        } catch (err: any) {
            console.error('[MAKE IPC] make-complete-costing-request-item error:', err);
            return { success: false, error: err.message || 'Failed to complete costing.' };
        }
    });

    ipcMain.handle('make-order-from-costing-request', async (_e, rawPayload: number | { requestId?: number; itemId?: number }) => {
        try {
            const session = requireSession();
            const payload = typeof rawPayload === 'number' ? { itemId: rawPayload } : (rawPayload || {});
            const { data: request, error: requestError } = await executeMakeRead(async client => {
                let query: any = client.from('make_costing_requests').select('*');
                query = payload.requestId ? query.eq('id', Number(payload.requestId)) : query.eq('id', -1);
                return await query.maybeSingle();
            }, 'get-costing-request-for-order');
            if (requestError || !request) throw requestError || new Error('Costing request was not found.');
            const explicitOrderGrant = permissionOverride(session, 'place_order_from_costing_request');
            const canOrder = Number(request.requested_by) === Number(session.userId) || canApproveOrder(session) || explicitOrderGrant === true;
            if (explicitOrderGrant === false && !canApproveOrder(session)) throw new Error('Forbidden: your user group cannot place orders from costing requests.');
            if (!canOrder) throw new Error('Only the request owner or an order approver can place this order.');
            const { data: rows, error: itemsError } = await executeMakeRead(async client => {
                let query: any = client.from('make_costing_request_items').select('*').eq('request_id', request.id).order('id');
                if (payload.itemId) query = query.eq('id', Number(payload.itemId));
                return await query;
            }, 'get-costing-request-items-for-order');
            if (itemsError) throw itemsError;
            const pricedRows = (rows || []).filter((row: any) => row.status === 'priced');
            if (!pricedRows.length) throw new Error('There are no priced items available to order.');
            if (payload.itemId && pricedRows.length !== 1) throw new Error('The selected costing item is not priced yet.');
            if (payload.requestId && pricedRows.length !== (rows || []).length) throw new Error('Finish pricing every item before placing the complete request as an order.');
            return { success: true, request: { id: request.id, request_number: request.request_number, customer_name: request.customer_name, customer_phone: request.customer_phone, remarks: request.remarks }, items: pricedRows.map((row: any) => ({ id: row.id, product_id: row.product_id, requestion_item_id: row.id, product_name: row.product_name || row.item_name, product_code: row.product_code, quantity: row.quantity, sale_price: row.sale_price, main_image: row.product_image, product_drawing_url: row.product_drawing_url, specification: row.specifications || [], sizes: row.sizes || [], colors: row.colors || [], max_discount_type: row.max_discount_type, max_discount_value: row.max_discount_value, notes: row.remarks || '' })) };
        } catch (err: any) {
            return { success: false, error: err.message || 'Could not prepare order.' };
        }
    });

    // ─── Product Parts & Departmental Costing IPC Handlers (Rev 2) ───────────
    const resolveMainPartsActor = (session: UserSession) => {
        const role = String(session.role || '').toLowerCase().trim();
        const groupName = String((session as any).user_group_name || (session as any).groupName || '').toLowerCase().trim();
        const perms: Record<string, any> = (session.permissions && typeof session.permissions === 'object') ? session.permissions : {};
        const permDept = String(perms.make_department || '').toLowerCase().trim();

        const isAdmin = role === 'superadmin' || role === 'admin' || groupName.includes('super admin') || groupName.includes('admin');
        const isAuditor = !isAdmin && (role === 'auditor' || role === 'make_auditor' || groupName.includes('auditor'));
        const isMetal = !isAdmin && !isAuditor && (role === 'metal_factory_manager' || permDept === 'metal' || groupName.includes('metal factory') || groupName.includes('metal manager'));
        const isWooden = !isAdmin && !isAuditor && !isMetal && (role === 'wooden_factory_manager' || permDept === 'wooden' || permDept === 'wood' || groupName.includes('wooden factory') || groupName.includes('wood factory') || groupName.includes('wooden manager'));
        const isFabric = !isAdmin && !isAuditor && !isMetal && !isWooden && (role === 'fabric_factory_manager' || permDept === 'fabric' || groupName.includes('fabric factory') || groupName.includes('fabric manager'));
        const isDeptMgr = isMetal || isWooden || isFabric;
        const department: 'metal' | 'wooden' | 'fabric' | null = isMetal ? 'metal' : (isWooden ? 'wooden' : (isFabric ? 'fabric' : null));
        const isDesigner = !isAdmin && !isAuditor && !isDeptMgr && (role === 'designer' || role === 'furniture_designer' || role === 'make_designer' || groupName.includes('designer') || Boolean(perms.set_make_cost_price && perms.set_make_sale_price));
        const isMainFm = !isAdmin && !isAuditor && !isDeptMgr && !isDesigner && (role === 'factory_manager' || role === 'factory manager' || role === 'make_factory_manager' || role === 'factory' || groupName.includes('factory'));
        const allowedDepartments: Array<'metal' | 'wooden' | 'fabric'> =
            (isAdmin || isMainFm || isDesigner) ? ['metal', 'wooden', 'fabric']
            : (isDeptMgr && department ? [department] : []);

        let editableSpecDepartments: Array<'metal' | 'wooden' | 'fabric'> = [];
        let editableCostDepartments: Array<'metal' | 'wooden' | 'fabric'> = [];
        if (isAdmin || isDesigner) {
            editableSpecDepartments = ['metal', 'wooden', 'fabric'];
            editableCostDepartments = ['metal', 'wooden', 'fabric'];
        } else if (isMainFm) {
            if (perms.edit_make_product_parts || perms.write_make_catalog) editableSpecDepartments = ['metal', 'wooden', 'fabric'];
            if (perms.edit_make_product_parts_cost) editableCostDepartments = ['metal', 'wooden', 'fabric'];
        } else if (isDeptMgr && department) {
            // D3: Departmental managers default read-only; spec and cost editing granted separately
            if (perms.edit_own_part_specs) editableSpecDepartments = [department];
            if (perms.edit_own_part_cost) editableCostDepartments = [department];
        }
        const editableDepartments = Array.from(new Set([...editableSpecDepartments, ...editableCostDepartments]));
        const canApprovePartCost = isAdmin || isDesigner;

        return {
            isAdmin,
            isDesigner,
            isMainFm,
            isDeptMgr,
            department,
            allowedDepartments,
            editableDepartments,
            editableSpecDepartments,
            editableCostDepartments,
            canViewProductParts: allowedDepartments.length > 0,
            canViewCombinedCost: isAdmin || isMainFm || isDesigner,
            canEditPartSpecs: editableSpecDepartments.length > 0,
            canEditPartCost: editableCostDepartments.length > 0,
            canApprovePartCost,
            canUpdatePartStatus: isAdmin || isMainFm || isDeptMgr,
        };
    };

    const resolveMainCostingState = (prod: any, enabledCount: number) => {
        if (enabledCount > 0 || prod?.costing_mode === 'parts') return 'parts';
        if (prod?.manual_cost_price !== null && prod?.manual_cost_price !== undefined) {
            const mv = Number(prod.manual_cost_price);
            if (mv > 0) return 'manual_populated';
            if (mv === 0 && Boolean(prod.manual_zero_cost_confirmed)) return 'manual_confirmed_zero';
        }
        if (prod?.cost_price !== null && prod?.cost_price !== undefined) {
            const lv = Number(prod.cost_price);
            if (lv > 0) return 'manual_populated';
            if (lv === 0) return 'manual_legacy_zero';
        }
        return 'manual_empty';
    };

    ipcMain.handle('make-get-product-parts', async (_e, productId: number) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            if (!actor.canViewProductParts) {
                return { success: false, error: 'Forbidden: you do not have permission to view manufacturing component costing.' };
            }
            const safePid = Number(productId);
            if (!Number.isFinite(safePid) || safePid <= 0) {
                return { success: false, error: 'Invalid product ID.' };
            }
            const { data: prod, error: prodErr } = await executeMakeRead(
                async client => await client.from('make_products').select('id,product_code,product_name,cost_price,costing_mode,manual_cost_price,manual_zero_cost_confirmed').eq('id', safePid).maybeSingle(),
                'get-product-for-parts',
            );
            if (prodErr || !prod) return { success: false, error: 'Catalog product not found.' };

            const { data: parts } = await executeMakeRead(async client => {
                let q = client.from('make_product_parts').select('*').eq('product_id', safePid);
                if (actor.isDeptMgr && actor.department) q = q.eq('department', actor.department);
                return await q.order('department', { ascending: true });
            }, 'get-make-product-parts');

            const filteredParts = (parts || []).filter((p: any) => actor.allowedDepartments.includes(p.department));
            const enabledCount = filteredParts.filter((p: any) => Boolean(p.is_enabled)).length;
            const costingState = actor.canViewCombinedCost ? resolveMainCostingState(prod, enabledCount) : null;
            return {
                success: true,
                product_id: safePid,
                product_name: prod.product_name,
                product_code: prod.product_code,
                costing_mode: actor.canViewCombinedCost ? (prod.costing_mode || 'manual') : null,
                costing_state: costingState,
                manual_cost_price: actor.canViewCombinedCost ? (prod.manual_cost_price ?? null) : null,
                manual_zero_cost_confirmed: actor.canViewCombinedCost ? Boolean(prod.manual_zero_cost_confirmed) : false,
                product_parts: filteredParts,
                allowed_departments: actor.allowedDepartments,
                editable_departments: actor.editableDepartments,
                editable_spec_departments: actor.editableSpecDepartments,
                editable_cost_departments: actor.editableCostDepartments,
                can_approve_part_cost: actor.canApprovePartCost,
                can_view_combined_cost: actor.canViewCombinedCost,
            };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to load product parts.' };
        }
    });

    ipcMain.handle('make-save-product-parts', async (_e, payload: { productId: number; parts: any[]; manual_cost_price?: number | null; manual_zero_cost_confirmed?: boolean; clear_manual_cost?: boolean }) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            if (!actor.editableDepartments.length) {
                return { success: false, error: 'Forbidden: you do not have permission to edit manufacturing parts or costing.' };
            }
            const safePid = Number(payload?.productId);
            const incoming = Array.isArray(payload?.parts) ? payload.parts : [];
            for (const p of incoming) {
                if (!actor.editableDepartments.includes(p?.department)) {
                    return { success: false, error: `Forbidden: you cannot edit the ${String(p?.department || '')} component.` };
                }
            }
            const hasManual = payload?.manual_cost_price !== undefined && payload?.manual_cost_price !== null;
            if ((hasManual || Boolean(payload?.clear_manual_cost)) && !actor.canApprovePartCost) {
                return { success: false, error: 'Forbidden: only administrators or designers can change direct manual product costing.' };
            }
            const normalizedParts = incoming.map((p: any) => {
                const copy = { ...p };
                if (copy.unit_cost_price === undefined && copy.cost_price !== undefined) {
                    copy.unit_cost_price = copy.cost_price;
                }
                return copy;
            });
            const { data, error } = await supabase.rpc('le_make_upsert_product_parts', {
                p_product_id: safePid,
                p_parts: normalizedParts,
                p_manual_cost: hasManual ? payload.manual_cost_price : null,
                p_manual_zero_confirmed: Boolean(payload?.manual_zero_cost_confirmed),
                p_actor: session.username || 'Desktop User',
                p_is_approver: actor.canApprovePartCost,
                p_allowed_departments: actor.editableDepartments,
                p_can_edit_specs: actor.canEditPartSpecs,
                p_can_edit_cost: actor.canEditPartCost,
                p_clear_manual_cost: Boolean(payload?.clear_manual_cost) && actor.canApprovePartCost,
            });
            if (error) return { success: false, error: error.message || 'Failed to save product parts.' };
            MakeSearchService.invalidateCache();
            return { success: true, result: actor.canViewCombinedCost ? data : { product_id: safePid } };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to save product parts.' };
        }
    });

    ipcMain.handle('make-decide-product-part-cost', async (_e, payload: { productId: number; department: string; decision: 'approve' | 'reject'; notes?: string }) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            if (!actor.canApprovePartCost) {
                return { success: false, error: 'Forbidden: only Administrators or Furniture Designers can approve or reject component cost proposals.' };
            }
            const { data, error } = await supabase.rpc('le_make_decide_product_part_cost', {
                p_product_id: Number(payload?.productId),
                p_department: String(payload?.department || '').toLowerCase(),
                p_decision: String(payload?.decision || '').toLowerCase(),
                p_notes: payload?.notes || null,
                p_actor: session.username || 'Desktop User',
            });
            if (error) return { success: false, error: error.message || 'Failed to process cost approval decision.' };
            MakeSearchService.invalidateCache();
            return { success: true, result: data };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to process cost approval decision.' };
        }
    });

    ipcMain.handle('make-get-ordered-product-parts', async (_e, filters: any = {}) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            if (!actor.canViewProductParts) {
                return { success: false, error: 'Forbidden: Product Parts is restricted to authorized manufacturing, design, and admin roles.' };
            }
            const reqDept = String(filters?.department || 'all').toLowerCase().trim();
            if (reqDept !== '' && reqDept !== 'all' && !actor.allowedDepartments.includes(reqDept as any)) {
                return { success: false, error: 'Forbidden: you cannot access another department\'s manufacturing parts or costing.' };
            }
            const activeDepts = (reqDept && reqDept !== 'all') ? [reqDept] : actor.allowedDepartments;

            const { data: partRows, error: partErr } = await executeMakeRead(async client => {
                let q = client.from('make_order_item_parts').select('*').in('department', activeDepts);
                if (filters?.status && filters.status !== 'all') q = q.eq('production_status', filters.status);
                if (filters?.orderId) q = q.eq('order_id', Number(filters.orderId));
                return await q.order('created_at', { ascending: false }).limit(1000);
            }, 'get-ordered-product-parts');
            if (partErr) throw partErr;

            const rows = partRows || [];
            const orderIds = Array.from(new Set(rows.map((r: any) => Number(r.order_id)).filter(Boolean)));
            const itemIds = Array.from(new Set(rows.map((r: any) => Number(r.order_item_id)).filter(Boolean)));
            const prodIds = Array.from(new Set(rows.map((r: any) => Number(r.product_id)).filter(Boolean)));

            const [ordersRes, itemsRes, prodsRes] = await Promise.all([
                orderIds.length ? executeMakeRead(async c => await c.from('make_orders').select('id,order_number,customer_name,customer_phone,furniture_name,status,current_stage,created_at,target_delivery_date,delivery_date').in('id', orderIds), 'parts-orders') : Promise.resolve({ data: [] }),
                itemIds.length ? executeMakeRead(async c => await c.from('make_order_items').select('id,order_id,product_id,product_name,quantity,size_label,dimensions_text,custom_size,custom_dimensions,color_name,spec_name,spec_details').in('id', itemIds), 'parts-items') : Promise.resolve({ data: [] }),
                prodIds.length ? executeMakeRead(async c => await c.from('make_products').select('id,product_code,product_name,main_image,description').in('id', prodIds), 'parts-products') : Promise.resolve({ data: [] }),
            ]);

            const ordersMap = new Map((ordersRes.data || []).map((o: any) => [Number(o.id), o]));
            const itemsMap = new Map((itemsRes.data || []).map((i: any) => [Number(i.id), i]));
            const prodsMap = new Map((prodsRes.data || []).map((p: any) => [Number(p.id), p]));

            const search = String(filters?.search || '').toLowerCase().trim();
            const enriched = rows
                .filter((r: any) => actor.allowedDepartments.includes(r.department))
                .map((r: any) => {
                    const o: any = ordersMap.get(Number(r.order_id)) || {};
                    const it: any = itemsMap.get(Number(r.order_item_id)) || {};
                    const pr: any = prodsMap.get(Number(r.product_id)) || {};
                    const orderedQty = Number(r.ordered_product_quantity || it.quantity || 1);
                    const qtyPerProd = Number(r.quantity_per_product || 1);
                    const reqQty = Number(r.required_quantity ?? Math.round(orderedQty * qtyPerProd * 100) / 100);
                    const unitCost = Number(r.unit_cost_price || 0);
                    const costPerProd = Number(r.cost_per_product ?? Math.round(qtyPerProd * unitCost * 100) / 100);
                    const totalCost = Number(r.total_cost_price ?? Math.round(reqQty * unitCost * 100) / 100);
                    return {
                        id: r.id,
                        order_id: r.order_id,
                        order_item_id: r.order_item_id,
                        product_id: r.product_id,
                        order_number: o.order_number || `MAKE-${r.order_id}`,
                        order_status: o.current_stage || o.status || 'Placed',
                        order_date: o.created_at || r.created_at,
                        expected_delivery_date: o.target_delivery_date || o.delivery_date || '',
                        customer_name: o.customer_name || 'Customer',
                        product_name: it.product_name || pr.product_name || o.furniture_name || 'Product',
                        product_code: pr.product_code || '',
                        product_image: pr.main_image || '',
                        product_dimensions: it.custom_dimensions || it.custom_size || it.dimensions_text || it.size_label || '',
                        product_color: it.color_name || '',
                        ordered_quantity: orderedQty,
                        department: r.department,
                        part_name: r.part_name || r.department,
                        material_spec: r.material_spec || '',
                        part_dimensions: r.dimensions || '',
                        color_finish: r.color_finish || '',
                        quality_grade: r.quality_grade || '',
                        quantity_per_product: qtyPerProd,
                        required_quantity: reqQty,
                        unit_cost_price: unitCost,
                        cost_per_product: costPerProd,
                        total_cost_price: totalCost,
                        drawing_url: r.drawing_url || '',
                        manufacturing_notes: r.manufacturing_notes || '',
                        production_status: r.production_status || 'pending',
                    };
                })
                .filter((row: any) => {
                    if (String(row.order_status).toLowerCase() === 'cancelled') return false;
                    if (!search) return true;
                    return `${row.order_number} ${row.customer_name} ${row.product_name} ${row.part_name} ${row.material_spec}`.toLowerCase().includes(search);
                });

            return { success: true, items: enriched, actor };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to load ordered product parts.' };
        }
    });

    ipcMain.handle('make-update-ordered-part-status', async (_e, payload: { id: number; production_status: string }) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            if (!actor.canUpdatePartStatus) {
                return { success: false, error: 'Forbidden: you cannot update part production status.' };
            }
            const nextStatus = String(payload?.production_status || '').toLowerCase();
            if (!['pending', 'in_production', 'completed'].includes(nextStatus)) {
                return { success: false, error: 'Invalid status.' };
            }
            const { data, error } = await supabase.rpc('le_make_update_order_part_status', {
                p_part_id: Number(payload?.id),
                p_status: nextStatus,
                p_actor: session.username || 'Desktop',
                p_allowed_departments: actor.allowedDepartments,
            });
            if (error) return { success: false, error: error.message || 'Failed to update status.' };
            return { success: true, result: data };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to update status.' };
        }
    });

    // BUG-D3 Fix: Secure main-process Electron BrowserWindow PDF export & printing for Product Parts worksheets
    ipcMain.handle('make-export-parts-worksheet', async (_e, payload: {
        mode: DesktopPartDept | 'consolidated';
        action: 'pdf' | 'print';
        partIds?: number[];
        filters?: any;
    }) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            const canGenerateDept = actor.isAdmin || actor.isMainFm || actor.isDeptMgr;
            const canGenerateConsolidated = actor.isAdmin || actor.isMainFm;
            if (!canGenerateDept) {
                return { success: false, error: 'Forbidden: you do not have permission to generate manufacturing worksheets.' };
            }

            const mode = payload?.mode;
            if (mode === 'consolidated') {
                if (!canGenerateConsolidated) {
                    return { success: false, error: 'Forbidden: consolidated multi-department worksheets are restricted to Administrators and Main Factory Manager.' };
                }
            } else if (mode === 'metal' || mode === 'wooden' || mode === 'fabric') {
                if (!actor.allowedDepartments.includes(mode)) {
                    return { success: false, error: `Forbidden: you cannot generate worksheets for the ${mode} department.` };
                }
            } else {
                return { success: false, error: 'Invalid worksheet department mode.' };
            }

            const activeDepts: DesktopPartDept[] = mode === 'consolidated' ? actor.allowedDepartments : [mode];
            const partIds = Array.isArray(payload?.partIds)
                ? payload.partIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
                : [];

            const { data: partRows, error: partErr } = await executeMakeRead(async client => {
                let q = client.from('make_order_item_parts').select('*').in('department', activeDepts);
                if (partIds.length > 0) q = q.in('id', partIds);
                if (payload?.filters?.status && payload.filters.status !== 'all') q = q.eq('production_status', payload.filters.status);
                return await q.order('created_at', { ascending: false }).limit(1000);
            }, 'export-parts-worksheet-rows');
            if (partErr) throw partErr;

            const rows = (partRows || []).filter((r: any) => actor.allowedDepartments.includes(r.department));
            const orderIds = Array.from(new Set(rows.map((r: any) => Number(r.order_id)).filter(Boolean)));
            const itemIds = Array.from(new Set(rows.map((r: any) => Number(r.order_item_id)).filter(Boolean)));
            const prodIds = Array.from(new Set(rows.map((r: any) => Number(r.product_id)).filter(Boolean)));

            const [ordersRes, itemsRes, prodsRes] = await Promise.all([
                orderIds.length ? executeMakeRead(async c => await c.from('make_orders').select('id,order_number,customer_name,furniture_name,status,current_stage').in('id', orderIds), 'ws-orders') : Promise.resolve({ data: [] }),
                itemIds.length ? executeMakeRead(async c => await c.from('make_order_items').select('id,product_name,quantity,size_label,dimensions_text,custom_size,custom_dimensions,color_name').in('id', itemIds), 'ws-items') : Promise.resolve({ data: [] }),
                prodIds.length ? executeMakeRead(async c => await c.from('make_products').select('id,product_name').in('id', prodIds), 'ws-products') : Promise.resolve({ data: [] }),
            ]);

            const ordersMap = new Map((ordersRes.data || []).map((o: any) => [Number(o.id), o]));
            const itemsMap = new Map((itemsRes.data || []).map((i: any) => [Number(i.id), i]));
            const prodsMap = new Map((prodsRes.data || []).map((p: any) => [Number(p.id), p]));
            const search = String(payload?.filters?.search || '').toLowerCase().trim();

            const enriched = rows
                .map((r: any) => {
                    const o: any = ordersMap.get(Number(r.order_id)) || {};
                    const it: any = itemsMap.get(Number(r.order_item_id)) || {};
                    const pr: any = prodsMap.get(Number(r.product_id)) || {};
                    const orderedQty = Number(r.ordered_product_quantity || it.quantity || 1);
                    const qtyPerProd = Number(r.quantity_per_product || 1);
                    const reqQty = Number(r.required_quantity ?? Math.round(orderedQty * qtyPerProd * 100) / 100);
                    const unitCost = Number(r.unit_cost_price || 0);
                    const costPerProd = Number(r.cost_per_product ?? Math.round(qtyPerProd * unitCost * 100) / 100);
                    const totalCost = Number(r.total_cost_price ?? Math.round(reqQty * unitCost * 100) / 100);
                    return {
                        id: r.id,
                        order_number: o.order_number || `MAKE-${r.order_id}`,
                        order_status: o.current_stage || o.status || 'Placed',
                        customer_name: o.customer_name || 'Customer',
                        product_name: it.product_name || pr.product_name || o.furniture_name || 'Product',
                        product_dimensions: it.custom_dimensions || it.custom_size || it.dimensions_text || it.size_label || '',
                        product_color: it.color_name || '',
                        ordered_quantity: orderedQty,
                        department: r.department as DesktopPartDept,
                        part_name: r.part_name || r.department,
                        material_spec: r.material_spec || '',
                        part_dimensions: r.dimensions || '',
                        color_finish: r.color_finish || '',
                        quality_grade: r.quality_grade || '',
                        quantity_per_product: qtyPerProd,
                        required_quantity: reqQty,
                        unit_cost_price: unitCost,
                        cost_per_product: costPerProd,
                        total_cost_price: totalCost,
                        drawing_url: r.drawing_url || '',
                        manufacturing_notes: r.manufacturing_notes || '',
                        production_status: r.production_status || 'pending',
                    };
                })
                .filter((row: any) => {
                    if (String(row.order_status).toLowerCase() === 'cancelled') return false;
                    if (!search) return true;
                    return `${row.order_number} ${row.customer_name} ${row.product_name} ${row.part_name} ${row.material_spec}`.toLowerCase().includes(search);
                });

            const html = renderMainWorksheetHtml({
                title:
                    mode === 'consolidated'
                        ? 'Consolidated Manufacturing Production Worksheet (All Departments)'
                        : `${departmentLabelMain(mode).replace(' Part', '')} Department — Production Worksheet`,
                departmentLabel: mode === 'consolidated' ? 'All Departments (Metal, Wooden & Fabric)' : `${mode.toUpperCase()} Department`,
                mode,
                generatedBy: session.fullName || session.username || 'Desktop User',
                canViewCombinedCost: actor.canViewCombinedCost,
                rows: enriched,
            });

            const stamp = new Date().toISOString().slice(0, 10);
            const defaultFileName = `LE-Worksheet-${mode}-${stamp}.pdf`;
            return await exportOrPrintPartsWorksheetHtml({
                html,
                action: payload?.action === 'print' ? 'print' : 'pdf',
                defaultFileName,
            });
        } catch (err: any) {
            return { success: false, error: err.message || 'Could not export manufacturing worksheet.' };
        }
    });

    // Secure native drawing upload for a product's manufacturing department component
    ipcMain.handle('make-upload-part-drawing', async (_e, payload: { productId: number; department: DesktopPartDept }) => {
        try {
            const session = requireSession();
            const actor = resolveMainPartsActor(session);
            const productId = Number(payload?.productId);
            const dept = String(payload?.department || '').toLowerCase() as DesktopPartDept;
            if (!Number.isInteger(productId) || productId < 1) {
                return { success: false, error: 'Invalid product ID.' };
            }
            if (!['metal', 'wooden', 'fabric'].includes(dept)) {
                return { success: false, error: 'Invalid component department.' };
            }
            if (!actor.editableSpecDepartments.includes(dept)) {
                return { success: false, error: `Forbidden: you do not have permission to upload ${dept} component drawings.` };
            }

            const validation = await MakeCadService.pickAndValidateFile('cad', BrowserWindow.getFocusedWindow());
            if ('canceled' in validation) {
                return { success: false, canceled: true };
            }

            const uploaded = await MakeCadService.uploadValidatedBuffer(
                validation.fileBuffer,
                validation.sanitizedFileName,
                validation.mimeType,
                `make-parts/${dept}/product-${productId}`,
                { entityType: 'make_product_parts', entityId: productId, fieldName: 'drawing_url' },
            );
            const ref = uploaded.durableKey || uploaded.publicUrl;
            if ((!uploaded.success && !uploaded.isPendingUpload) || !ref) {
                return { success: false, error: uploaded.error || 'Drawing upload failed.' };
            }
            return { success: true, url: ref, fileName: validation.sanitizedFileName, pending: !!uploaded.isPendingUpload };
        } catch (err: any) {
            return { success: false, error: err.message || 'Failed to upload component drawing.' };
        }
    });
}
