/**
 * ipc-handlers.ts
 * All Electron IPC handlers — rewritten from SQLite to Supabase.
 * Call registerHandlers() once after app is ready.
 */

import { app, ipcMain, dialog, BrowserWindow } from 'electron';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import https from 'https';
import bcrypt from 'bcryptjs';
let sharpModule: any = null;
try {
    sharpModule = require('sharp');
} catch (err) {
    console.warn('[IPC] sharp native module not loaded:', err);
}

import supabase, { supabaseClient, nasClient, isNasOnline, decryptEmbeddedCredentials, bootstrapPublicClientConfig, reinitSupabaseClients, getNasStorageUrl, getNasStorageCandidates, getCfAccessHeaders, getNasStorageAuthHeaders, loadConfig, saveSupabaseConfig, getDbClients, getNasJwtDiagnostics } from './supabase';
import { DurableOutboxService } from './services/outbox/DurableOutboxService';
import { DurableUploadService } from './services/media/DurableUploadService';
import { SupabaseQuotaManager } from './services/quota/SupabaseQuotaManager';
import { ConsolidatedHealthEngine } from './services/health/ConsolidatedHealthEngine';
import mysql from 'mysql2/promise';
import * as licenseManager from './license-manager';
import { getConnectedDevices, setBackupNode, registerDevice, DEVICE_ID } from './device-monitor';
import { encryptObject, encryptField, decryptRows, decryptObject, decryptField } from './field-encryption';
import { enqueue, enqueueGraph, getQueueStats } from './write-queue';
import * as cache from './cache-manager';
import { saveSession, loadSession, clearSession } from './session-vault';
import { encryptStandardSecret, decryptStandardSecret } from './secure-storage';
import { autoUpdater } from 'electron-updater';
import { LocalEntityCache } from './local-cache';
import { BackgroundSyncEngine } from './sync-engine';
import { SessionManager, UserSession } from './session-manager';
import { registerMakeHandlers } from './ipc/handlers/make';
import { resolveUsernameEmail } from './services/auth/username-email-resolver';
import { resolveAuthenticatedProfile } from './services/auth/authenticated-profile-resolver';
import { isAuthenticationConnectivityError, isAuthenticationServiceUnavailable } from './services/auth/auth-error-classification';
import { NASConnectionManager } from './services/make/NASConnectionManager';
import { MakeCadService } from './services/make/MakeCadService';
import { MakeOrderService } from './services/make/MakeOrderService';
import { MakeProductionService } from './services/make/MakeProductionService';
import { isApprovedCloudflareDbTunnelUrl, isApprovedCloudflareTunnelUrl } from './utils/cloudflareTunnel';
import { WindowsNotificationService } from './services/WindowsNotificationService';
import { WatchdogService } from './services/WatchdogService';
import { generateLicenseForMachine } from './services/license-generation';
import { getRuntimeEnvironment, isLoopbackEndpoint, isNonProductionEnvironment } from './runtime-environment';
import { toError, isMissingSchemaError } from './utils/postgrestError';
import { enrichMakeOrders, fetchUserFullNamesById } from './services/make/orderRelations';
import { buildLedgerNotesWithMetadata, parseLedgerMetadataFromNotes } from './utils/ledgerMetadata';
import { generateNextProductCode, safeOptionalListQuery } from './utils/productSchema';
import { buildSchemaSafeBillFields } from './utils/billingSchema';
import { QuotationService } from './services/quotation/QuotationService';
import {
    FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
    FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE,
    isSuperadminSession,
    sanitizeUserFacingErrorMessage,
    wrapIpcListenerForVisibility,
} from './utils/visibilityPolicy';

const BCRYPT_ROUNDS = 12;
const HOSTINGER_UPLOAD_URL = process.env.HOSTINGER_UPLOAD_URL || 'https://leadingedge.com.bd/api/upload_image.php';
const HOSTINGER_UPLOAD_SECRET = process.env.HOSTINGER_UPLOAD_SECRET || '';
const MAX_IMAGE_UPLOAD_BYTES = 500 * 1024;

function quotePostgrestValue(value: unknown): string {
    const cleaned = String(value ?? '').replace(/[\0\r\n]/g, '');
    return `"${cleaned.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function isUserDataRestrictedPath(filePath: string, approvedRoots: string[]): boolean {
    try {
        const resolved = path.resolve(filePath);
        const userDataRoot = path.resolve(app.getPath('userData'));
        const isInside = (parent: string, child: string) => {
            const rel = path.relative(parent, child);
            return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
        };
        if (isInside(userDataRoot, resolved)) {
            return !approvedRoots.some((root) => isInside(path.resolve(root), resolved));
        }
    } catch {}
    return false;
}

function isAuthenticationDatabaseAccessError(error: any): boolean {
    if (!error || typeof error !== 'object') return false;
    const code = String(error.code || '').toUpperCase();
    const status = Number(error.status || error.statusCode || 0);
    const message = String(error.message || '').toLowerCase();
    return ['PGRST301', '42501'].includes(code)
        || status === 401 || status === 403
        || /database authorization rejected|postgrest authentication error|invalid database jwt|permission denied/.test(message);
}

function isAuthenticationApplicationAccessError(error: any): boolean {
    if (!error || typeof error !== 'object') return false;
    const status = Number(error.status || error.statusCode || 0);
    const message = String(error.message || '').toLowerCase();
    const invalidCredentials = /invalid login credentials|invalid email or password/.test(message);
    return (!invalidCredentials && status === 401)
        || /invalid api key|no api key found|publishable key is invalid/.test(message);
}

function getAuthenticationUnavailableMessage(): string {
    const config = loadConfig();
    const environment = getRuntimeEnvironment();
    if (environment === 'development' && isLoopbackEndpoint(config.url)) {
        return `The isolated development authentication service is unavailable at ${config.url}. Install or open Docker Desktop and wait until its engine is running, then start LE-SOFT with "npm run electron:dev" so the launcher can start and verify local Supabase Auth. If you start the app directly with Electron, the local authentication service will not be prepared. Provision a development account in the local Supabase stack; production accounts are not copied into development. Use the installed production release for your production account. Your credentials were not checked.`;
    }
    return `The ${environment} authentication service is unavailable. Your credentials were not checked; verify that this environment's database and authentication services are running, then retry.`;
}

async function optimizeImageBuffer(buffer: Buffer): Promise<Buffer> {
    if (!sharpModule) return buffer;
    try {
        const metadata = await sharpModule(buffer, { failOnError: false }).metadata();
        const sourceWidth = metadata.width || 1600;

        const attempts = [
            { width: Math.min(sourceWidth, 1600), quality: 82 },
            { width: Math.min(sourceWidth, 1280), quality: 74 },
            { width: Math.min(sourceWidth, 1024), quality: 66 },
            { width: Math.min(sourceWidth, 800), quality: 58 },
            { width: Math.min(sourceWidth, 640), quality: 48 },
            { width: Math.min(sourceWidth, 480), quality: 38 },
            { width: Math.min(sourceWidth, 360), quality: 30 },
        ];

        let optimized = buffer;
        for (const attempt of attempts) {
            optimized = await sharpModule(buffer, { failOnError: false })
                .rotate()
                .resize({ width: attempt.width, withoutEnlargement: true })
                .webp({ quality: attempt.quality, effort: 6 })
                .toBuffer();
            if (optimized.length <= MAX_IMAGE_UPLOAD_BYTES) break;
        }

        return optimized;
    } catch {
        return buffer;
    }
}

export function toPublicStorageUrl(url: string | null | undefined): string {
    if (!url) return '';
    if (isNonProductionEnvironment()) return url;
    return url
        .replace(/^http:\/\/192\.168\.\d+\.\d+:8081/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/100\.\d+\.\d+\.\d+:8081/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/localhost:8081/i, 'https://storage.lenas.me')
        .replace(/^http:\/\/127\.0\.0\.1:8081/i, 'https://storage.lenas.me');
}

async function uploadOptimizedImage(buffer: Buffer, filenamePrefix: string): Promise<string> {
    const optimized = await optimizeImageBuffer(buffer);
    const finalFilename = `${filenamePrefix}_${Date.now()}.webp`;

    try {
        const staged = await DurableUploadService.getInstance().stageFile(
            optimized,
            finalFilename,
            'image/webp',
            'product-images',
            undefined,
            { autoDispatch: false }
        );

        const result = await DurableUploadService.getInstance().dispatchUpload(staged.id);
        if (result.success || result.status === 'buffered_supabase') {
            return result.activeUrl || `${getNasStorageUrl() || 'http://127.0.0.1:8081'}/files/product-images/${finalFilename}`;
        }
        if (result.status === 'staged_local') {
            return `file://${staged.localPath}`;
        }
    } catch (err: any) {
        console.warn('[uploadOptimizedImage] DurableUploadService exception, falling back to direct pipeline:', err.message);
    }

    const candidates = getNasStorageCandidates();
    if (candidates.length > 0) {
        for (const candidateUrl of candidates) {
            try {
                const formData = new FormData();
                formData.append('file', new Blob([new Uint8Array(optimized)], { type: 'image/webp' }), finalFilename);

                const cfHeaders = isApprovedCloudflareTunnelUrl(candidateUrl) ? getCfAccessHeaders() : {};
                const response = await fetch(`${candidateUrl.replace(/\/$/, '')}/upload`, { 
                    method: 'POST', 
                    body: formData,
                    headers: {
                        'x-subfolder': 'product-images',
                        ...getNasStorageAuthHeaders(),
                        ...cfHeaders
                    },
                    signal: AbortSignal.timeout(20000)
                });
                if (response.ok) {
                    const data = await response.json();
                    if (data.success) {
                        return `${candidateUrl.replace(/\/$/, '')}/files/product-images/${finalFilename}`;
                    }
                }
            } catch {}
        }
    }

    throw new Error('Failed to upload image');
}

async function createSystemNotification(input: {
    title: string;
    message?: string;
    recipientId?: number | null;
    actionPath?: string | null;
    actionLabel?: string | null;
    notificationKey?: string | null;
    metadata?: Record<string, any>;
}) {
    if (input.notificationKey) {
        const { data: existing } = await supabase
            .from('notifications')
            .select('id')
            .eq('notification_key', input.notificationKey)
            .eq('is_read', false)
            .maybeSingle();
        if (existing?.id) return existing;
    }

    const { data, error } = await supabase.from('notifications').insert({
        title: input.title,
        message: input.message || null,
        recipient_id: input.recipientId ?? null,
        action_path: input.actionPath || null,
        action_label: input.actionLabel || null,
        notification_key: input.notificationKey || null,
        metadata: input.metadata || {},
    }).select('id').single();
    if (error) throw error;
    return data;
}

async function checkLowStockForProduct(productId: number) {
    if (!productId) return;
    const { data: product, error } = await supabase
        .from('products')
        .select('id,name,quantity,low_stock_threshold,low_stock_alert_enabled')
        .eq('id', productId)
        .maybeSingle();
    if (error || !product) return;

    const threshold = Number(product.low_stock_threshold || 0);
    const quantity = Number(product.quantity || 0);
    if (!product.low_stock_alert_enabled || threshold <= 0 || quantity > threshold) return;

    await createSystemNotification({
        title: `Low stock: ${product.name}`,
        message: `${product.name} has ${quantity.toLocaleString()} in usable stock. Threshold is ${threshold.toLocaleString()}.`,
        actionPath: `/masters/products/${product.id}/ledger`,
        actionLabel: 'Open product ledger',
        notificationKey: `low_stock:${product.id}`,
        metadata: { product_id: product.id, quantity, threshold, type: 'low_stock' },
    }).catch(err => console.error('[low-stock-alert] failed:', err));
}

// ── Super Admin seeder ───────────────────────────────────────────────────────
/**
 * generateFirstTimePassword()
 *
 * Creates a cryptographically random 16-character password for the superadmin
 * account on first-time system setup.
 *
 * Character set excludes visually ambiguous characters (0, O, I, l, 1)
 * so the password can be read and typed accurately from a dialog or log file.
 *
 * SECURITY: This password is NEVER stored in plaintext anywhere in the code.
 * It is shown once in a dialog, logged to app.log, then discarded from memory.
 * The only thing stored in the DB is the bcrypt hash.
 */
function getScopedAdminNasClient() {
    return nasClient || null;
}

function formatRpcErrorMessage(err: any, fallback: string): string {
    if (!err) return fallback;
    const raw = String(err.message || err.details || err.hint || '').trim();
    return raw || fallback;
}

async function checkAndSeedSuperAdmin() {
    // Desktop builds must not carry service_role keys or seed privileged accounts locally.
    console.log('[SEED] Skipping desktop superadmin auto-seeding (server-side provisioned without desktop service_role).');
}

// ── Brute-force helpers (normalized case-insensitively like PostgreSQL & vault) ──
const loginAttempts: Map<string, { count: number; lastAttempt: number }> = new Map();
function normalizeLoginKey(username: string): string {
    return String(username || '').trim().toLowerCase();
}
function checkBruteForce(username: string) {
    const key = normalizeLoginKey(username);
    const rec = loginAttempts.get(key);
    if (!rec) return { locked: false };
    const minutesSince = (Date.now() - rec.lastAttempt) / 60000;
    if (rec.count >= 5 && minutesSince < 15) {
        return { locked: true, remaining: Math.ceil(15 - minutesSince) };
    }
    if (minutesSince >= 15) loginAttempts.delete(key);
    return { locked: false };
}
function recordFailedLogin(username: string) {
    const key = normalizeLoginKey(username);
    const rec = loginAttempts.get(key) || { count: 0, lastAttempt: 0 };
    loginAttempts.set(key, { count: rec.count + 1, lastAttempt: Date.now() });
}
function resetLoginAttempts(username: string) { loginAttempts.delete(normalizeLoginKey(username)); }

// ── MySQL pool (website integration) ─────────────────────────────────────────
let mysqlPool: mysql.Pool | null = null;
try {
    const cfgPath = path.join(app.getPath('userData'), 'mysql-config.json');
    if (fs.existsSync(cfgPath)) {
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
        mysqlPool = mysql.createPool({ host: cfg.host, user: cfg.user, password: cfg.password, database: cfg.database, port: cfg.port || 3306, waitForConnections: true, connectionLimit: 5 });
    }
} catch { /* MySQL optional */ }

// ── MySQL sync helpers ────────────────────────────────────────────────────────
export function setMySQLPool(pool: any): void {
    mysqlPool = pool;
}

async function syncProductToMySQL(p: { localId: number; name: string; sku: string; category: string; sellingPrice: number; description: string; imagePath: string; quantity: number }) {
    if (!mysqlPool) return;
    const { localId, name, sku, category, sellingPrice, description, imagePath, quantity } = p;
    const [[existing]]: any = await mysqlPool.query('SELECT id FROM products WHERE le_local_id = ?', [localId]);
    if (existing) {
        await mysqlPool.query('UPDATE products SET name=?, price=?, description=?, image=?, is_visible=1 WHERE le_local_id=?', [name, sellingPrice, description, imagePath, localId]);
        await mysqlPool.query('UPDATE products SET quantity=? WHERE le_local_id=?', [quantity, localId]);
    } else {
        const id = `le-${localId}-${Date.now()}`;
        await mysqlPool.query('INSERT IGNORE INTO products (id, le_local_id, name, price, description, image, is_visible) VALUES (?,?,?,?,?,?,1)', [id, localId, name, sellingPrice, description, imagePath]);
        if (category) await mysqlPool.query('INSERT IGNORE INTO product_categories (product_id, category_name) VALUES (?,?)', [id, category]);
    }
}
export async function syncStockToMySQL(localId: number, soldQty: number, syncId?: string, invoiceNumber?: string): Promise<void> {
    if (!mysqlPool) {
        throw new Error('[MySQLSync] MySQL connection pool is not configured or offline; cannot sync stock');
    }
    const dedupKey = syncId || (invoiceNumber ? `sync_${invoiceNumber}_${localId}` : `sync_p${localId}_q${soldQty}_${Date.now()}`);

    // Destination-enforced idempotency: ensure table exists on MySQL destination
    try {
        await mysqlPool.query(`
            CREATE TABLE IF NOT EXISTS le_stock_sync_idempotency (
                dedup_key VARCHAR(191) PRIMARY KEY,
                invoice_number VARCHAR(100),
                product_id INT NOT NULL,
                quantity INT NOT NULL,
                synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB;
        `);
    } catch (createErr: any) {
        // If CREATE TABLE fails (e.g. read-only/DML-only user), check if table already exists
        try {
            await mysqlPool.query('SELECT 1 FROM le_stock_sync_idempotency LIMIT 1');
        } catch {
            throw new Error(`[MySQLSync] Idempotency schema prerequisite missing: table 'le_stock_sync_idempotency' does not exist on MySQL destination and cannot be auto-provisioned: ${createErr.message}`);
        }
    }

    const connection = await mysqlPool.getConnection();
    try {
        await connection.beginTransaction();

        // 1. Record the idempotency marker on the MySQL destination inside the transaction.
        // Direct INSERT relies on the PRIMARY KEY constraint and avoids InnoDB gap-lock deadlocks
        // caused by preliminary SELECT ... FOR UPDATE on non-existent keys in MySQL 8.
        try {
            await connection.query(
                'INSERT INTO le_stock_sync_idempotency (dedup_key, invoice_number, product_id, quantity) VALUES (?, ?, ?, ?)',
                [dedupKey, invoiceNumber || null, localId, soldQty]
            );
        } catch (insertErr: any) {
            if (insertErr.code === 'ER_DUP_ENTRY' || insertErr.errno === 1062 || insertErr.message?.includes('Duplicate entry')) {
                console.log(`[MySQLSync] Operation ${dedupKey} was already applied on MySQL destination. Skipping duplicate decrement.`);
                await connection.rollback();
                return;
            }
            throw insertErr;
        }

        // 3. Decrement stock safely on destination
        const [updateResult]: any = await connection.query(
            'UPDATE products SET quantity = GREATEST(quantity - ?, 0) WHERE le_local_id = ?',
            [soldQty, localId]
        );

        if (updateResult && updateResult.affectedRows === 0) {
            throw new Error(`Product with le_local_id ${localId} not found on MySQL destination`);
        }

        await connection.commit();
    } catch (err: any) {
        await connection.rollback();
        throw new Error(`[MySQLSync] Failed to decrement MySQL stock for product ${localId}: ${err.message}`);
    } finally {
        connection.release();
    }
}

// ── In-memory presence stores ─────────────────────────────────────────────────
const userPresence: Map<number, number> = new Map();
const userTyping: Map<string, number> = new Map();

// ── Supabase audit helper ─────────────────────────────────────────────────────
async function writeAuditLog(params: { module: string; action: string; entity_type?: string; entity_id?: string | number; description?: string; old_value?: any; new_value?: any; performed_by: string }) {
    try {
        await supabase.from('system_audit_log').insert({
            module: params.module, action: params.action,
            entity_type: params.entity_type || null,
            entity_id: params.entity_id != null ? String(params.entity_id) : null,
            description: params.description || null,
            old_value: params.old_value != null ? JSON.stringify(params.old_value) : null,
            new_value: params.new_value != null ? JSON.stringify(params.new_value) : null,
            performed_by: params.performed_by,
        });
    } catch { }
}

// ─────────────────────────────────────────────────────────────────────────────
export function registerHandlers() {
    // Make handler registration idempotent: ensure calling registerHandlers()
    // multiple times doesn't attempt to register the same channel twice.
    // We wrap ipcMain.handle with a small shim that removes any existing
    // handler for the channel before registering the new one.
    try {
        const _origHandle = (ipcMain as any).handle.bind(ipcMain);
        (ipcMain as any).handle = (channel: string, listener: any) => {
            try { ipcMain.removeHandler(channel); } catch (e) { /* ignore */ }
            return _origHandle(
                channel,
                wrapIpcListenerForVisibility(channel, listener, () => SessionManager.getSession()),
            );
        };
    } catch (e) {
        // If we can't patch, fall back to normal behavior — registration
        // may throw if called twice, which will be handled by caller.
    }

    // Register Fortified MAKE Module Handlers
    registerMakeHandlers();

    // Register durable custom handlers for background outbox processing
    DurableOutboxService.registerCustomHandler('mysql_stock_sync', async (payload: any) => {
        const { product_id, quantity, invoice_number, sync_id } = payload || {};
        if (product_id && quantity) {
            await syncStockToMySQL(Number(product_id), Number(quantity), sync_id, invoice_number);
            await checkLowStockForProduct(Number(product_id)).catch(() => {});
        }
    });

    /**
     * Resolves the active authenticated session strictly from the Electron Main Process.
     * Throws an error if no active session is present.
     */
    function requireSession(): UserSession {
        const session = SessionManager.getSession();
        if (!session) {
            throw new Error('Unauthorized: Authentication required');
        }
        if (SessionManager.isOperatorSessionExpired()) {
            clearSession();
            SessionManager.clearSession();
            if (typeof (cache as any).clearAll === 'function') (cache as any).clearAll();
            throw new Error('Unauthorized: Session expired');
        }
        return session;
    }

    /**
     * Verifies if the active session user has the superadmin role.
     */
    function isSessionSuperadmin(session?: UserSession | null): boolean {
        const s = session !== undefined ? session : SessionManager.getSession();
        return (s?.role || '').toLowerCase() === 'superadmin';
    }

    /**
     * Verifies if the active session user is admin or superadmin.
     */
    function isSessionAdminOrSuper(session?: UserSession | null): boolean {
        const s = session !== undefined ? session : SessionManager.getSession();
        const r = (s?.role || '').toLowerCase();
        return r === 'superadmin' || r === 'admin';
    }

    /**
     * Enforces superadmin-only access for technical infrastructure & database health handlers.
     */
    function requireSuperadmin(): UserSession {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Superadmin access required.');
        }
        return session;
    }

    // ═══ DATABASE HEALTH ═════════════════════════════════════════════════════
    ipcMain.handle('ping-supabase', async () => {
        requireSuperadmin();
        try {
            if (!nasClient) {
                return { connected: false, error: 'Database client is not configured.' };
            }
            const { error } = await nasClient.from('companies').select('id').limit(1);
            if (error) return { connected: false, error: error.message };
            return { connected: true };
        } catch (e: any) {
            return { connected: false, error: e.message };
        }
    });

    ipcMain.handle('get-superadmin-database-status', async (_e, opts?: { forceRefresh?: boolean }) => {
        requireSuperadmin();
        return await ConsolidatedHealthEngine.getInstance().getSuperadminDatabaseStatus(opts?.forceRefresh !== false);
    });

    ipcMain.handle('check-website-status', async () => {
        requireSuperadmin();
        const targets = [
            { id: 'staff-portal', label: 'Staff Portal', url: 'https://portal.leadingedge.com.bd/' },
            { id: 'main-website', label: 'Main Website', url: 'https://leadingedge.com.bd/' },
        ];

        const check = (target: typeof targets[number]) => new Promise((resolve) => {
            const startedAt = Date.now();
            const req = https.request(target.url, { method: 'GET', timeout: 8000, headers: { 'User-Agent': 'LE-SOFT-Website-Health/1.0' } }, (res) => {
                const statusCode = res.statusCode || null;
                res.resume();
                resolve({
                    ...target,
                    status: statusCode !== null && statusCode < 400 ? 'online' : 'degraded',
                    statusCode,
                    responseTimeMs: Date.now() - startedAt,
                });
            });
            req.on('timeout', () => req.destroy(new Error('Website check timed out')));
            req.on('error', () => resolve({
                ...target,
                status: 'offline',
                statusCode: null,
                responseTimeMs: Date.now() - startedAt,
            }));
            req.end();
        });

        const sites = await Promise.all(targets.map(check));
        return { checkedAt: new Date().toISOString(), sites };
    });

    // ═══ CACHE & PERFORMANCE ════════════════════════════════════════════════
    /**
     * preload-cache — called by the renderer AFTER successful login.
     * Loads all frequently-used data into memory, decrypted.
     * Progress events are pushed via 'cache-load-progress'.
     */
    ipcMain.handle('preload-cache', async () => {
        try {
            await cache.preloadCache();
            return { success: true, stats: cache.getCacheStats() };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('get-cache-stats', async () => {
        return cache.getCacheStats();
    });

    // ═══ WRITE QUEUE STATUS ══════════════════════════════════════════════════
    ipcMain.handle('get-queue-stats', async () => {
        return getQueueStats();
    });

    // ═══ CHAT & PRESENCE ═════════════════════════════════════════════════════
    ipcMain.handle('update-user-presence', async (_e, userId?: number) => {
        const session = requireSession();
        const uid = Number(session.id) || Number(userId);
        if (uid) {
            userPresence.set(uid, Date.now());
        }
        return { success: true };
    });

    ipcMain.handle('get-online-users', async () => {
        requireSession();
        const now = Date.now();
        const onlineIds: number[] = [];
        for (const [uid, lastSeen] of userPresence.entries()) {
            if (now - lastSeen < 15000) onlineIds.push(uid);
            else userPresence.delete(uid); // clean up stale
        }
        return onlineIds;
    });

    ipcMain.handle('set-typing-status', async (_e, payload: any = {}) => {
        const session = requireSession();
        const senderId = Number(session.id);
        const receiverId = Number(payload.receiverId);
        const isTyping = !!payload.isTyping;
        const key = `${senderId}->${receiverId}`;
        if (isTyping) userTyping.set(key, Date.now());
        else userTyping.delete(key);
        return { success: true };
    });

    ipcMain.handle('get-typing-status', async (_e, { receiverId }: any = {}) => {
        requireSession();
        const now = Date.now();
        const typingIds: number[] = [];
        for (const [key, lastTyping] of userTyping.entries()) {
            const [sId, rId] = key.split('->').map(Number);
            if (rId === Number(receiverId)) {
                if (now - lastTyping < 4000) typingIds.push(sId);
                else userTyping.delete(key);
            }
        }
        return typingIds;
    });

    ipcMain.handle('get-chat-messages', async (_e, { senderId, receiverId }: any = {}) => {
        const session = requireSession();
        const uid = Number(session.id);
        const otherId = Number(senderId) === uid ? Number(receiverId) : Number(senderId);
        const { data, error } = await supabase.from('internal_messages')
            .select('*')
            .or(`and(sender_id.eq.${uid},receiver_id.eq.${otherId}),and(sender_id.eq.${otherId},receiver_id.eq.${uid})`)
            .order('created_at', { ascending: true });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('send-chat-message', async (_e, msg: any = {}) => {
        const session = requireSession();
        const senderId = Number(session.id);
        const receiverId = Number(msg.receiverId);
        const { messageType, content, fileName } = msg;

        // Encrypt message content if it's not a file path (though file paths could be encrypted too)
        const encrypted = encryptObject({ content, file_name: fileName || null });

        const { data, error } = await supabase.from('internal_messages').insert({
            sender_id: senderId, 
            receiver_id: receiverId, 
            message_type: messageType || 'text', 
            ...encrypted
        }).select('id').single();

        if (error) throw error;

        // Autogenerate a system notification so the recipient gets alerted immediately
        await supabase.from('notifications').insert({
            title: 'New Chat Message',
            message: messageType === 'text' ? (String(content || '').substring(0, 50) + (String(content || '').length > 50 ? '...' : '')) : 'Sent you an attachment',
            sender_id: senderId,
            recipient_id: receiverId,
            action_path: '/email',
            action_label: 'Open messages',
            metadata: { type: 'chat_message', sender_id: senderId },
        });

        return { success: true, id: data.id };
    });

    // ═══ INTERNAL EMAIL SYSTEM ═══════════════════════════════════════════════
    ipcMain.handle('email-get-inbox', async (_e, userId?: number) => {
        const session = requireSession();
        const uid = isSessionAdminOrSuper(session) && userId ? Number(userId) : Number(session.id);
        if (!uid) return [];
        const { data, error } = await supabase.from('system_emails').select('*, sender:sender_id(full_name, email)').eq('receiver_id', uid).eq('is_deleted_by_receiver', false).order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('email-get-sent', async (_e, userId?: number) => {
        const session = requireSession();
        const uid = isSessionAdminOrSuper(session) && userId ? Number(userId) : Number(session.id);
        if (!uid) return [];
        const { data, error } = await supabase.from('system_emails').select('*, receiver:receiver_id(full_name, email)').eq('sender_id', uid).eq('is_deleted_by_sender', false).order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('email-send', async (_e, emailPayload: any = {}) => {
        const session = requireSession();
        const senderId = Number(session.id);
        const { receiverId, subject, body } = emailPayload;
        if (!receiverId) return { success: false, error: 'Recipient is required' };
        const { error } = await supabase.from('system_emails').insert({
            sender_id: senderId, receiver_id: Number(receiverId), subject: subject || '(No Subject)', body: body || ''
        });
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('email-mark-read', async (_e, emailId: number) => {
        const session = requireSession();
        const uid = Number(session.id);
        let query = supabase.from('system_emails').update({ is_read: true }).eq('id', emailId);
        if (!isSessionAdminOrSuper(session)) {
            query = query.eq('receiver_id', uid);
        }
        const { error } = await query;
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('email-delete', async (_e, { emailId, folder }: { emailId: number, folder: 'inbox' | 'sent' }) => {
        const session = requireSession();
        const uid = Number(session.id);
        const field = folder === 'inbox' ? 'is_deleted_by_receiver' : 'is_deleted_by_sender';
        const userField = folder === 'inbox' ? 'receiver_id' : 'sender_id';
        let query = supabase.from('system_emails').update({ [field]: true }).eq('id', emailId);
        if (!isSessionAdminOrSuper(session)) {
            query = query.eq(userField, uid);
        }
        const { error } = await query;
        if (error) throw error;
        return { success: true };
    });



    // ═══ GROUPS ══════════════════════════════════════════════════════════════════

    ipcMain.handle('get-groups', async () => {
        requireSession();
        const { data, error } = await supabase.from('groups').select('*, parent:groups!parent_group_id(name)').order('name');
        if (error) throw error;
        return decryptRows(data || []).map((g: any) => ({ ...g, parent_name: g.parent?.name || null }));
    });

    ipcMain.handle('create-group', async (_e, group) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { name, parent, nature } = group;
        let parentId: number | null = null;
        if (parent && parent !== 'Primary') {
            const { data } = await supabase.from('groups').select('id').eq('name', parent).maybeSingle();
            parentId = data?.id || null;
        }
        const { data, error } = await supabase.from('groups').insert({ name, parent_group_id: parentId, nature: nature || null, company_id: 1 }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'CREATE',
            entity_type: 'group',
            entity_id: data.id,
            description: `Created accounting group "${name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('update-group', async (_e, id: number, group: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { name, parent, nature } = group;
        let parentId: number | null = null;
        if (parent && parent !== 'Primary') {
            const { data } = await supabase.from('groups').select('id').eq('name', parent).maybeSingle();
            parentId = data?.id || null;
        }
        if (parentId && Number(parentId) === Number(id)) {
            throw new Error('A group cannot be under itself.');
        }
        const { error } = await supabase.from('groups').update({
            name,
            parent_group_id: parentId,
            nature: parent === 'Primary' ? nature : null
        }).eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'UPDATE',
            entity_type: 'group',
            entity_id: id,
            description: `Updated accounting group "${name}" (#${id})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('delete-group', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('groups').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'DELETE',
            entity_type: 'group',
            entity_id: id,
            description: `Deleted accounting group #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ LEDGERS ═════════════════════════════════════════════════════════════════

    ipcMain.handle('get-ledgers', async () => {
        requireSession();
        const { data, error } = await supabase.from('ledgers').select('*, group:groups(name)').order('name');
        if (error) throw toError(error, 'Failed to fetch ledgers.');
        return decryptRows(data || []).map((l: any) => {
            const meta = parseLedgerMetadataFromNotes(l.notes);
            return {
                ...l,
                group_name: l.group?.name || null,
                store_name: l.store_name || meta.store_name || '',
                payment_method: l.payment_method || meta.payment_method || '',
            };
        });
    });

    ipcMain.handle('create-ledger', async (_e, ledger) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { name, group, openingBalance, type, mailingName, address, gstin, contactPerson, contactNumber, email, notes, paymentStatus, storeName, paymentMethod } = ledger;
        const { data: grp } = await supabase.from('groups').select('id').eq('name', group).maybeSingle();
        const persistedNotes = buildLedgerNotesWithMetadata(notes, { storeName, paymentMethod });
        const { data, error } = await supabase.from('ledgers').insert({
            name,
            group_id: grp?.id || null,
            opening_balance: openingBalance || 0,
            opening_balance_type: type || 'Dr',
            mailing_name: mailingName || '',
            address: address || '',
            tax_reg_no: gstin || '',
            contact_person: contactPerson || '',
            contact_number: contactNumber || '',
            email: email || '',
            notes: persistedNotes,
            payment_status: paymentStatus || 'OPEN',
            company_id: 1,
        }).select('id').single();
        if (error) throw toError(error, 'Failed to create ledger.');
        await writeAuditLog({
            module: 'Accounts',
            action: 'CREATE',
            entity_type: 'ledger',
            entity_id: data.id,
            description: `Created ledger "${name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('delete-ledger', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('ledgers').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'DELETE',
            entity_type: 'ledger',
            entity_id: id,
            description: `Deleted ledger #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ VOUCHERS ════════════════════════════════════════════════════════════════

    ipcMain.handle('get-vouchers', async () => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        const canReadVouchers = isSessionAdminOrSuper(session)
            || !!session.permissions?.['read_accounts']
            || !!session.permissions?.['write_accounts']
            || !!session.permissions?.['read_voucher']
            || ['accountant', 'auditor', 'make_auditor', 'manager'].includes(role);
        if (!canReadVouchers) {
            throw new Error('Unauthorized: Accounts access required');
        }
        const { data, error } = await supabase.from('vouchers').select('*, voucher_entries(ledger_id, amount, type, ledger:ledgers(name))').order('date', { ascending: false }).order('id', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []).map((v: any) => ({ ...v, particulars: v.voucher_entries?.map((e: any) => e.ledger?.name).filter(Boolean).join(', ') || '' }));
    });

    ipcMain.handle('create-voucher', async (_e, voucher) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { voucherType, voucherDate, narration, rows } = voucher;
        const { data: maxRow } = await supabase.from('vouchers').select('voucher_number').eq('voucher_type', voucherType).order('id', { ascending: false }).limit(1).maybeSingle();
        const voucherNumber = String((parseInt(maxRow?.voucher_number || '0') || 0) + 1);
        const rowsList = Array.isArray(rows) ? rows : [];
        const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
        if (rowsList.length > 0) {
            for (const r of rowsList) {
                if (r?.type !== 'Dr' && r?.type !== 'Cr') {
                    throw new Error('Each voucher row must specify type "Dr" or "Cr".');
                }
                const debitVal = Number(r?.debit || 0);
                const creditVal = Number(r?.credit || 0);
                if (!Number.isFinite(debitVal) || !Number.isFinite(creditVal) || debitVal < 0 || creditVal < 0) {
                    throw new Error('Voucher entry amounts must be finite non-negative numbers.');
                }
                if (debitVal > 0 && creditVal > 0) {
                    throw new Error('A single voucher entry row cannot carry both debit and credit amounts.');
                }
            }
            const totalDebit = round2(rowsList.reduce((s: number, r: any) => s + (r.type === 'Dr' ? (Number(r.debit) || 0) : 0), 0));
            const totalCredit = round2(rowsList.reduce((s: number, r: any) => s + (r.type === 'Cr' ? (Number(r.credit) || 0) : 0), 0));
            if (Math.abs(totalDebit - totalCredit) > 0.01) {
                throw new Error(`Voucher entries are unbalanced (Debit: ${totalDebit.toFixed(2)}, Credit: ${totalCredit.toFixed(2)}).`);
            }
        }
        const computedDebitTotal = round2(rowsList.reduce((s: number, r: any) => s + (r.type === 'Dr' ? (Number(r.debit) || 0) : 0), 0));
        const totalAmount = rowsList.length > 0 ? computedDebitTotal : round2(Number(voucher?.total_amount) || 0);
        if (!Number.isFinite(totalAmount) || totalAmount < 0) {
            throw new Error('Voucher total_amount must be a finite non-negative number.');
        }
        const { data: vData, error: vErr } = await supabase.from('vouchers').insert({ voucher_type: voucherType, voucher_number: voucherNumber, date: voucherDate, narration, total_amount: totalAmount, company_id: 1 }).select('id').single();
        if (vErr) throw vErr;
        try {
            for (const row of rowsList) {
                const { data: lRow, error: lErr } = await supabase.from('ledgers').select('id').eq('name', row.particulars).maybeSingle();
                if (lErr) throw lErr;
                if (row.particulars && !lRow?.id) {
                    throw new Error(`Ledger "${row.particulars}" was not found. Voucher posting aborted to preserve ledger integrity.`);
                }
                const amount = round2(row.type === 'Dr' ? Number(row.debit) : Number(row.credit));
                const { error: entryErr } = await supabase.from('voucher_entries').insert({ voucher_id: vData.id, ledger_id: lRow?.id || null, amount, type: row.type });
                if (entryErr) throw entryErr;
            }
        } catch (entryInsertErr) {
            await supabase.from('voucher_entries').delete().eq('voucher_id', vData.id);
            await supabase.from('vouchers').delete().eq('id', vData.id);
            throw entryInsertErr;
        }
        await writeAuditLog({
            module: 'Accounts',
            action: 'CREATE',
            entity_type: 'voucher',
            entity_id: vData.id,
            description: `Created ${voucherType} voucher #${voucherNumber} (Total: ${totalAmount})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: vData.id, voucherNumber };
    });

    ipcMain.handle('delete-voucher', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        await supabase.from('voucher_entries').delete().eq('voucher_id', id);
        const { error } = await supabase.from('vouchers').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'DELETE',
            entity_type: 'voucher',
            entity_id: id,
            description: `Deleted voucher #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ VOUCHER TYPES ═══════════════════════════════════════════════════════════

    ipcMain.handle('get-voucher-types', async () => {
        const session = requireSession();
        try {
            const { data, error } = await supabase.from('voucher_types').select('*').order('name');
            if (error) {
                if (error.code === '42P01') {
                    return [
                        { id: 1, name: 'Payment', description: 'Payment transactions', is_active: true },
                        { id: 2, name: 'Receipt', description: 'Receipt transactions', is_active: true },
                        { id: 3, name: 'Contra', description: 'Bank/cash transactions', is_active: true },
                        { id: 4, name: 'Journal', description: 'Adjustment entries', is_active: true },
                        { id: 5, name: 'Sales', description: 'Sales vouchers', is_active: true },
                        { id: 6, name: 'Purchase', description: 'Purchase vouchers', is_active: true },
                        { id: 7, name: 'Credit Note', description: 'Sales returns', is_active: true },
                        { id: 8, name: 'Debit Note', description: 'Purchase returns', is_active: true }
                    ];
                }
                throw error;
            }
            if (!data || data.length === 0) {
                const defaultTypes = [
                    { name: 'Payment', description: 'Payment transactions', is_active: true, company_id: 1 },
                    { name: 'Receipt', description: 'Receipt transactions', is_active: true, company_id: 1 },
                    { name: 'Contra', description: 'Bank/cash transactions', is_active: true, company_id: 1 },
                    { name: 'Journal', description: 'Adjustment entries', is_active: true, company_id: 1 },
                    { name: 'Sales', description: 'Sales vouchers', is_active: true, company_id: 1 },
                    { name: 'Purchase', description: 'Purchase vouchers', is_active: true, company_id: 1 },
                    { name: 'Credit Note', description: 'Sales returns', is_active: true, company_id: 1 },
                    { name: 'Debit Note', description: 'Purchase returns', is_active: true, company_id: 1 }
                ];
                if (!isSessionAdminOrSuper(session) && !['manager', 'accountant'].includes((session.role || '').toLowerCase())) {
                    return defaultTypes.map((t, idx) => ({ id: idx + 1, ...t }));
                }
                const { data: seeded, error: seedError } = await supabase.from('voucher_types').insert(defaultTypes).select('*');
                if (seedError) {
                    console.error('Error seeding default voucher types:', seedError);
                    return defaultTypes.map((t, idx) => ({ id: idx + 1, ...t }));
                }
                return seeded;
            }
            return data;
        } catch (err) {
            console.error('get-voucher-types error:', err);
            return [
                { id: 1, name: 'Payment', description: 'Payment transactions', is_active: true },
                { id: 2, name: 'Receipt', description: 'Receipt transactions', is_active: true },
                { id: 3, name: 'Contra', description: 'Bank/cash transactions', is_active: true },
                { id: 4, name: 'Journal', description: 'Adjustment entries', is_active: true },
                { id: 5, name: 'Sales', description: 'Sales vouchers', is_active: true },
                { id: 6, name: 'Purchase', description: 'Purchase vouchers', is_active: true },
                { id: 7, name: 'Credit Note', description: 'Sales returns', is_active: true },
                { id: 8, name: 'Debit Note', description: 'Purchase returns', is_active: true }
            ];
        }
    });

    ipcMain.handle('create-voucher-type', async (_e, payload) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { data, error } = await supabase.from('voucher_types').insert({
            name: payload.name,
            description: payload.description || '',
            is_active: payload.is_active !== false,
            company_id: 1
        }).select('*').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'CREATE',
            entity_type: 'voucher_type',
            entity_id: data.id,
            description: `Created voucher type "${payload.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, data };
    });

    ipcMain.handle('update-voucher-type', async (_e, id, payload) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { data, error } = await supabase.from('voucher_types').update({
            name: payload.name,
            description: payload.description || '',
            is_active: payload.is_active !== false
        }).eq('id', id).select('*').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'UPDATE',
            entity_type: 'voucher_type',
            entity_id: id,
            description: `Updated voucher type "${payload.name}" (#${id})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, data };
    });

    ipcMain.handle('delete-voucher-type', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('voucher_types').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Accounts',
            action: 'DELETE',
            entity_type: 'voucher_type',
            entity_id: id,
            description: `Deleted voucher type #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ INVENTORY — UNITS ═══════════════════════════════════════════════════════

    ipcMain.handle('get-units', async () => {
        requireSession();
        const { data, error } = await supabase.from('units').select('*').order('name');
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('create-unit', async (_e, unit) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { data, error } = await supabase.from('units').insert({ name: unit.name, symbol: unit.symbol, precision: unit.precision || 0, company_id: 1 }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'CREATE',
            entity_type: 'unit',
            entity_id: data.id,
            description: `Created unit "${unit.name}" (${unit.symbol})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('delete-unit', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('units').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'unit',
            entity_id: id,
            description: `Deleted unit #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ INVENTORY — STOCK GROUPS ════════════════════════════════════════════════

    ipcMain.handle('get-stock-groups', async () => {
        requireSession();
        const { data: groupsData, error: groupsError } = await supabase.from('stock_groups').select('*, parent:stock_groups!parent_id(name)').order('name');
        if (groupsError) throw groupsError;

        const { data: productsData, error: productsError } = await supabase.from('products').select('id, stock_group_id');
        if (productsError) throw productsError;

        const decryptedGroups = decryptRows(groupsData || []).map((g: any) => ({ 
            ...g, 
            parent_name: g.parent?.name || null 
        }));

        const productCounts: Record<number, number> = {};
        (productsData || []).forEach((p: any) => {
            if (p.stock_group_id) {
                const sgId = Number(p.stock_group_id);
                productCounts[sgId] = (productCounts[sgId] || 0) + 1;
            }
        });

        return decryptedGroups.map((g: any) => ({
            ...g,
            product_count: productCounts[Number(g.id)] || 0
        }));
    });

    ipcMain.handle('create-stock-group', async (_e, group) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        let parentId: number | null = null;
        if (group.parent && group.parent !== 'Primary') {
            const { data } = await supabase.from('stock_groups').select('id').eq('name', group.parent).maybeSingle();
            parentId = data?.id || null;
        }
        const { data, error } = await supabase.from('stock_groups').insert({ name: group.name, parent_id: parentId, company_id: 1 }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'CREATE',
            entity_type: 'stock_group',
            entity_id: data.id,
            description: `Created stock group "${group.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('update-stock-group', async (_e, id: number, group: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        if (group.parentId && Number(group.parentId) === Number(id)) {
            throw new Error('A stock group cannot be under itself.');
        }
        const parentId = group.parentId ? Number(group.parentId) : null;
        const { error } = await supabase
            .from('stock_groups')
            .update({
                name: group.name,
                parent_id: parentId,
            })
            .eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'UPDATE',
            entity_type: 'stock_group',
            entity_id: id,
            description: `Updated stock group "${group.name}" (#${id})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('delete-stock-group', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('stock_groups').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'stock_group',
            entity_id: id,
            description: `Deleted stock group #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ INVENTORY — STOCK ITEMS ═════════════════════════════════════════════════

    ipcMain.handle('get-stock-items', async () => {
        requireSession();
        const { data, error } = await supabase.from('stock_items').select('*, group:stock_groups(name), unit:units(name,symbol)').order('name');
        if (error) throw error;
        return decryptRows(data || []).map((i: any) => ({ ...i, group_name: i.group?.name || null, unit_name: i.unit?.name || null, unit_symbol: i.unit?.symbol || null }));
    });

    ipcMain.handle('create-stock-item', async (_e, item) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { name, group, unit, openingQty, openingRate } = item;
        const { data: uRow } = await supabase.from('units').select('id').eq('name', unit).maybeSingle();
        const { data: gRow } = await supabase.from('stock_groups').select('id').eq('name', group).maybeSingle();
        const openValue = (Number(openingQty) || 0) * (Number(openingRate) || 0);
        const { data, error } = await supabase.from('stock_items').insert({ name, group_id: gRow?.id || null, unit_id: uRow?.id || null, opening_qty: openingQty || 0, opening_rate: openingRate || 0, opening_value: openValue, company_id: 1 }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'CREATE',
            entity_type: 'stock_item',
            entity_id: data.id,
            description: `Created stock item "${name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('delete-stock-item', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('stock_items').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'stock_item',
            entity_id: id,
            description: `Deleted stock item #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ COMPANIES ════════════════════════════════════════════════════════════════

    ipcMain.handle('get-companies', async () => {
        requireSession();
        const { data, error } = await supabase.from('companies').select('*').order('name');
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('create-company', async (_e, c) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { data, error } = await supabase.from('companies').insert({ name: c.name, mailing_name: c.mailingName || c.name, address: c.address || '', country: c.country || 'Bangladesh', state: c.state || '', phone: c.phone || '', email: c.email || '', financial_year_from: c.financialYearFrom || '', books_begin_from: c.booksBeginFrom || '', base_currency_symbol: c.currencySymbol || '৳' }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Company',
            action: 'CREATE',
            entity_type: 'company',
            entity_id: data.id,
            description: `Created company "${c.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id };
    });

    // ═══ DASHBOARD ════════════════════════════════════════════════════════════════

    ipcMain.handle('get-dashboard-stats', async () => {
        requireSession();
        try {
            const [ledgers, groups, stockItems, products, bills, recentV] = await Promise.all([
                supabase.from('ledgers').select('id'),
                supabase.from('user_groups').select('id'),
                supabase.from('stock_items').select('id'),
                supabase.from('products').select('id'),
                supabase.from('bills').select('id,grand_total'),
                supabase.from('bills').select('id,invoice_number,grand_total,created_at').order('created_at', { ascending: false }).limit(5),
            ]);
            return {
                ledgerCount: (ledgers.data || []).length,
                groupCount: (groups.data || []).length,
                voucherCount: (bills.data || []).length,
                totalTransactions: (bills.data || []).reduce((s: number, v: any) => s + (v.grand_total || 0), 0),
                stockItemCount: (products.data || []).length || (stockItems.data || []).length,
                productCount: (products.data || []).length,
                totalRevenue: (bills.data || []).reduce((s: number, b: any) => s + (b.grand_total || 0), 0),
                recentVouchers: (recentV.data || []).map((b: any) => ({
                    id: b.id,
                    voucher_number: b.invoice_number || `INV-${b.id}`,
                    voucher_type: 'Sales Invoice',
                    total_amount: b.grand_total || 0,
                    date: b.created_at
                })),
            };
        } catch (e: any) {
            console.error('[DASHBOARD STATS] Error fetching stats:', e);
            return {
                ledgerCount: 0, groupCount: 0, voucherCount: 0,
                totalTransactions: 0, stockItemCount: 0, productCount: 0,
                totalRevenue: 0, recentVouchers: []
            };
        }
    });

    // ═══ PRODUCTS ════════════════════════════════════════════════════════════════

    ipcMain.handle('get-godowns', async () => {
        requireSession();
        const { data, error } = await supabase.from('godowns').select('*').order('name');
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('create-godown', async (_e, g) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { data, error } = await supabase.from('godowns').insert({ 
            name: g.name, 
            location: g.location || '', 
            description: g.description || '', 
            total_rows: Number(g.totalRows ?? g.total_rows ?? 0),
            racks_per_row: Number(g.racksPerRow ?? g.racks_per_row ?? 0),
            bins_per_rack: Number(g.binsPerRack ?? g.bins_per_rack ?? 0),
            company_id: 1 
        }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'CREATE',
            entity_type: 'godown',
            entity_id: data?.id,
            description: `Created godown "${g.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data?.id };
    });

    ipcMain.handle('update-godown', async (_e, g) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('godowns').update({ 
            name: g.name, 
            location: g.location || '', 
            description: g.description || '',
            total_rows: Number(g.totalRows ?? g.total_rows ?? 0),
            racks_per_row: Number(g.racksPerRow ?? g.racks_per_row ?? 0),
            bins_per_rack: Number(g.binsPerRack ?? g.bins_per_rack ?? 0)
        }).eq('id', g.id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'UPDATE',
            entity_type: 'godown',
            entity_id: g.id,
            description: `Updated godown "${g.name}" (#${g.id})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('delete-godown', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('godowns').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'godown',
            entity_id: id,
            description: `Deleted godown #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('get-products', async (_e, filterOpts?: { includeStashed?: boolean }) => {
        requireSession();
        // Fetch all products in chunks if they exceed 1000 (Supabase limit)
        let allData: any[] = [];
        let from = 0;
        const PAGE_SIZE = 1000;
        let hasMore = true;
        const includeStashed = filterOpts?.includeStashed ?? false;

        const cachedProducts = LocalEntityCache.getCache('products');
        if (cachedProducts && cachedProducts.length > 0 && !filterOpts) {
            return cachedProducts;
        }

        try {
            while (hasMore) {
                let queryBuilder = supabase
                    .from('products')
                    .select('*, unit:units(name,symbol), group:stock_groups(name)')
                    .order('name')
                    .range(from, from + PAGE_SIZE - 1);

                if (!includeStashed) {
                    queryBuilder = queryBuilder.neq('status', 'STASHED');
                }

                const { data, error } = await queryBuilder;

                if (error) throw error;
                if (!data || data.length === 0) {
                    hasMore = false;
                } else {
                    allData = [...allData, ...data];
                    from += PAGE_SIZE;
                    if (data.length < PAGE_SIZE) hasMore = false;
                }
            }
            const productIds = allData.map((p: any) => p.id).filter(Boolean);
            const { data: damagedRows } = productIds.length
                ? await supabase
                    .from('damaged_goods')
                    .select('product_id, quantity, status')
                    .in('product_id', productIds)
                    .in('status', ['DAMAGED', 'IN_REPAIR'])
                : { data: [] as any[] };
            const damagedMap = new Map<number, number>();
            (damagedRows || []).forEach((row: any) => {
                const productId = Number(row.product_id);
                damagedMap.set(productId, (damagedMap.get(productId) || 0) + Number(row.quantity || 0));
            });

            // BUG-20 fix: Decrypt rows consistently with search-products-detailed
            const mapped = allData.map((p: any) => ({
                ...p,
                unit_name: p.unit?.name || null,
                unit_symbol: p.unit?.symbol || null,
                group_name: p.group?.name || null,
                damaged_quantity: damagedMap.get(Number(p.id)) || 0,
                total_stock_including_damaged: Number(p.quantity || 0) + (damagedMap.get(Number(p.id)) || 0),
            }));
            const resultRows = decryptRows(mapped);
            if (!filterOpts) LocalEntityCache.setCache('products', resultRows);
            return resultRows;
        } catch (error) {
            console.error('[IPC] get-products error:', error);
            throw error;
        }
    });

    ipcMain.handle('get-product', async (_e, id: number) => {
        requireSession();
        const { data, error } = await supabase
            .from('products')
            .select('*, unit:units(name,symbol), group:stock_groups(name)')
            .eq('id', id)
            .maybeSingle();
        if (error) throw toError(error, 'Failed to fetch product.');
        if (!data) return null;
        const attributeValues = await safeOptionalListQuery(
            Promise.resolve(
                supabase
                    .from('product_attribute_values')
                    .select('id, value, attribute:product_attributes(id,name,input_type,options)')
                    .eq('product_id', id)
            )
        );
        return {
            ...data,
            product_code: (data as any).product_code || data.sku || '',
            unit_name: data.unit?.name || null,
            unit_symbol: data.unit?.symbol || null,
            group_name: data.group?.name || null,
            supplier_name: null,
            attributes: attributeValues
        };
    });

    async function generateProductCode(product: any, stockGroupId: number | null) {
        return generateNextProductCode(supabase, product || {}, stockGroupId);
    }

    ipcMain.handle('create-product', async (_e, product) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { name, category, purchasePrice, sellingPrice, taxRate, hsnCode, description, unit, stockGroup, imagePath, quantity, godownId, locationRow, locationRack, locationBin, originType, attributes, lowStockThreshold, lowStockAlertEnabled } = product;
        const { data: uRow } = await supabase.from('units').select('id').eq('name', unit).maybeSingle();
        const { data: gRow } = await supabase.from('stock_groups').select('id').eq('name', stockGroup).maybeSingle();
        const { data: originRow, error: originError } = await supabase
            .from('product_origins')
            .select('*')
            .eq('origin_key', originType || 'LOCAL')
            .maybeSingle();
        if (originError) throw toError(originError, 'Failed to verify product origin.');
        if (originRow?.requires_superadmin && !isSessionSuperadmin(session)) {
            throw new Error(`${originRow.name} products can only be created by Super Admin.`);
        }
        const generated = await generateProductCode(product, gRow?.id || null);
        const { data, error } = await supabase.from('products').insert({
            name,
            sku: generated.code,
            category: category || '',
            purchase_price: purchasePrice || 0,
            selling_price: sellingPrice || 0,
            tax_rate: taxRate || 0,
            hsn_code: hsnCode || '',
            description: description || '',
            unit_id: uRow?.id || null,
            stock_group_id: gRow?.id || null,
            company_id: 1,
            image_path: imagePath || '',
            quantity: quantity || 0,
            godown_id: godownId || null,
            location_row: locationRow || null,
            location_rack: locationRack || null,
            location_bin: locationBin || null,
            low_stock_threshold: Number(lowStockThreshold || 0),
            low_stock_alert_enabled: lowStockAlertEnabled !== false,
        }).select('id').single();
        if (error) throw toError(error, 'Failed to create product.');
        if (attributes && Array.isArray(attributes) && attributes.length > 0) {
            const { error: attrError } = await supabase.from('product_attribute_values').upsert(
                attributes
                    .filter((entry: any) => entry.attributeId && entry.value !== undefined)
                    .map((entry: any) => ({
                        product_id: data.id,
                        attribute_id: Number(entry.attributeId),
                        value: String(entry.value || ''),
                        updated_at: new Date().toISOString(),
                    })),
                { onConflict: 'product_id,attribute_id' }
            );
            if (attrError && !isMissingSchemaError(attrError)) {
                console.warn('[create-product] Could not save custom product attributes:', attrError.message || attrError);
            }
        }
        syncProductToMySQL({ localId: data.id, name, sku: generated.code, category: category || '', sellingPrice: sellingPrice || 0, description: description || '', imagePath: imagePath || '', quantity: quantity || 0 });
        await checkLowStockForProduct(data.id);
        await writeAuditLog({
            module: 'Inventory',
            action: 'CREATE',
            entity_type: 'product',
            entity_id: data.id,
            description: `Created product "${name}" (${generated.code})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: data.id, sku: generated.code, product_code: generated.code };
    });

    ipcMain.handle('update-product', async (_e, product) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { id, name, category, purchasePrice, sellingPrice, taxRate, hsnCode, description, unit, stockGroup, imagePath, quantity, godownId, locationRow, locationRack, locationBin, originType, attributes, lowStockThreshold, lowStockAlertEnabled } = product;
        const { data: uRow } = await supabase.from('units').select('id').eq('name', unit).maybeSingle();
        const { data: gRow } = await supabase.from('stock_groups').select('id').eq('name', stockGroup).maybeSingle();
        const { data: originRow, error: originError } = await supabase
            .from('product_origins')
            .select('*')
            .eq('origin_key', originType || 'LOCAL')
            .maybeSingle();
        if (originError) throw toError(originError, 'Failed to verify product origin.');
        if (originRow?.requires_superadmin && !isSessionSuperadmin(session)) {
            throw new Error(`${originRow.name} products can only be updated by Super Admin.`);
        }
        const { data: oldProd } = await supabase
            .from('products')
            .select('purchase_price, selling_price, sku, hsn_code, godown_id, quantity, low_stock_threshold, low_stock_alert_enabled')
            .eq('id', id)
            .maybeSingle();
        const nextPurchasePrice = purchasePrice ?? oldProd?.purchase_price ?? 0;
        const nextSellingPrice = sellingPrice ?? oldProd?.selling_price ?? 0;
        const nextQuantity = quantity ?? oldProd?.quantity ?? 0;
        const { error } = await supabase.from('products').update({
            name,
            category: category || '',
            purchase_price: nextPurchasePrice,
            selling_price: nextSellingPrice,
            tax_rate: taxRate || 0,
            hsn_code: hsnCode !== undefined ? (hsnCode || '') : (oldProd?.hsn_code ?? ''),
            description: description || '',
            unit_id: uRow?.id || null,
            stock_group_id: gRow?.id || null,
            image_path: imagePath || '',
            quantity: nextQuantity,
            godown_id: godownId !== undefined ? (godownId || null) : (oldProd?.godown_id ?? null),
            location_row: locationRow || null,
            location_rack: locationRack || null,
            location_bin: locationBin || null,
            low_stock_threshold: lowStockThreshold ?? oldProd?.low_stock_threshold ?? 0,
            low_stock_alert_enabled: lowStockAlertEnabled ?? oldProd?.low_stock_alert_enabled ?? true,
        }).eq('id', id);
        if (error) throw toError(error, 'Failed to update product.');
        if (attributes && Array.isArray(attributes) && attributes.length > 0) {
            const { error: attrError } = await supabase.from('product_attribute_values').upsert(
                attributes
                    .filter((entry: any) => entry.attributeId && entry.value !== undefined)
                    .map((entry: any) => ({
                        product_id: id,
                        attribute_id: Number(entry.attributeId),
                        value: String(entry.value || ''),
                        updated_at: new Date().toISOString(),
                    })),
                { onConflict: 'product_id,attribute_id' }
            );
            if (attrError && !isMissingSchemaError(attrError)) {
                console.warn('[update-product] Could not save custom product attributes:', attrError.message || attrError);
            }
        }
        
        // Log price changes cleanly in audit log (and product_price_history when table exists)
        const priceChanged = Boolean(oldProd && (Number(oldProd.purchase_price) !== Number(nextPurchasePrice) || Number(oldProd.selling_price) !== Number(nextSellingPrice)));
        if (priceChanged && oldProd) {
            const { error: phError } = await supabase.from('product_price_history').insert({
                product_id: id,
                old_purchase_price: oldProd.purchase_price,
                new_purchase_price: nextPurchasePrice,
                old_selling_price: oldProd.selling_price,
                new_selling_price: nextSellingPrice,
                changed_by: actor
            });
            if (phError && !isMissingSchemaError(phError)) {
                console.warn('[update-product] Price history log warning:', phError.message || phError);
            }
        }
        
        syncProductToMySQL({ localId: id, name, sku: oldProd?.sku || '', category: category || '', sellingPrice: nextSellingPrice, description: description || '', imagePath: imagePath || '', quantity: nextQuantity });
        await checkLowStockForProduct(id);
        await writeAuditLog({
            module: 'Inventory',
            action: 'UPDATE',
            entity_type: 'product',
            entity_id: id,
            description: priceChanged && oldProd
                ? `Updated product #${id} (${name}); purchase: ${oldProd.purchase_price}->${nextPurchasePrice}, selling: ${oldProd.selling_price}->${nextSellingPrice}`
                : `Updated product #${id} (${name})`,
            performed_by: actor,
        });
        return { success: true };
    });

    ipcMain.handle('get-product-ledger-detail', async (_e, id: number) => {
        requireSession();
        const product = await (async () => {
            const { data, error } = await supabase
                .from('products')
                .select('*, unit:units(name,symbol), group:stock_groups(name)')
                .eq('id', id)
                .maybeSingle();
            if (error) throw toError(error, 'Failed to fetch product detail.');
            return data;
        })();
        if (!product) return null;

        const [purchaseItems, requisitionItems, attributes, salesItems, priceHistory, damagedRows] = await Promise.all([
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('purchase_bill_items')
                        .select('*, purchase_bill:purchase_bills(id,bill_number,bill_date,grand_total,supplier:ledgers(id,name,notes,contact_number))')
                        .eq('product_id', id)
                        .order('id', { ascending: false })
                )
            ),
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('purchase_requisition_items')
                        .select('*, requisition:purchase_requisitions(id,requisition_number,status,required_delivery_date,supplier_ledger_id,created_at)')
                        .eq('product_id', id)
                        .order('id', { ascending: false })
                )
            ),
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('product_attribute_values')
                        .select('id,value,attribute:product_attributes(id,name,input_type,options)')
                        .eq('product_id', id)
                )
            ),
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('bill_items')
                        .select('*, bill:bills(id,invoice_number,created_at,billed_by,grand_total,customer:billing_customers(name))')
                        .eq('product_id', id)
                        .order('id', { ascending: false })
                )
            ),
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('product_price_history')
                        .select('*')
                        .eq('product_id', id)
                        .order('created_at', { ascending: false })
                )
            ),
            safeOptionalListQuery(
                Promise.resolve(
                    supabase
                        .from('damaged_goods')
                        .select('*')
                        .eq('product_id', id)
                        .order('created_at', { ascending: false })
                )
            ),
        ]);

        const supplierMap = new Map<number, any>();
        (purchaseItems || []).forEach((item: any) => {
            const supplier = item.purchase_bill?.supplier;
            if (supplier?.id) {
                const meta = parseLedgerMetadataFromNotes(supplier.notes);
                supplierMap.set(Number(supplier.id), { ...supplier, store_name: meta.store_name });
            }
        });

        return {
            product: {
                ...product,
                product_code: (product as any).product_code || product.sku || '',
                unit_name: product.unit?.name || null,
                unit_symbol: product.unit?.symbol || null,
                group_name: product.group?.name || null,
                supplier_name: Array.from(supplierMap.values())[0]?.name || null,
            },
            suppliers: Array.from(supplierMap.values()),
            purchaseItems: purchaseItems || [],
            requisitionItems: requisitionItems || [],
            salesItems: (salesItems || []).map((s: any) => ({
                ...s,
                bill: s.bill ? { ...s.bill, customer_name: s.bill.customer?.name || null } : s.bill,
            })),
            priceHistory: priceHistory || [],
            damagedGoods: damagedRows || [],
            activeDamagedQuantity: (damagedRows || [])
                .filter((row: any) => row.status === 'DAMAGED' || row.status === 'IN_REPAIR')
                .reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0),
            attributes: attributes || [],
            lastPurchase: (purchaseItems || [])[0] || null,
        };
    });

    ipcMain.handle('get-product-requisition-summary', async (_e, productId: number, filters?: any) => {
        requireSession();
        const id = Number(productId);
        if (!Number.isFinite(id) || id <= 0) throw new Error('Valid product ID is required.');

        const productQuery = supabase
            .from('products')
            .select('id,name,sku,quantity,unit:units(name,symbol),group:stock_groups(name)')
            .eq('id', id)
            .maybeSingle();

        const lastPurchaseQuery = supabase
            .from('purchase_bill_items')
            .select('rate, amount, qty, purchase_bill:purchase_bills(bill_date,bill_number,supplier:ledgers(name))')
            .eq('product_id', id)
            .order('id', { ascending: false })
            .limit(1)
            .maybeSingle();

        let salesQuery = supabase
            .from('bill_items')
            .select('quantity, price, bill:bills!inner(id,invoice_number,created_at,billed_by,grand_total,customer:billing_customers(name))')
            .eq('product_id', id)
            .order('id', { ascending: false })
            .limit(25);

        if (filters?.fromDate) {
            salesQuery = salesQuery.gte('bill.created_at', `${filters.fromDate}T00:00:00`);
        }
        if (filters?.toDate) {
            salesQuery = salesQuery.lte('bill.created_at', `${filters.toDate}T23:59:59`);
        }

        const [{ data: product, error: productError }, { data: lastPurchase, error: purchaseError }, { data: sales, error: salesError }] = await Promise.all([
            productQuery,
            lastPurchaseQuery,
            salesQuery,
        ]);

        if (productError) throw productError;
        if (purchaseError) throw purchaseError;
        if (salesError) throw salesError;
        if (!product) throw new Error('Product not found.');

        const saleRows = (sales || []).map((row: any) => ({
            ...row,
            bill: row.bill ? { ...row.bill, customer_name: row.bill.customer?.name || null } : row.bill,
        }));
        const totalSoldQty = saleRows.reduce((sum: number, row: any) => sum + Number(row.quantity || 0), 0);
        const totalSalesAmount = saleRows.reduce((sum: number, row: any) => sum + Number(row.price || 0), 0);
        const productData = product as any;

        return {
            product: {
                ...product,
                unit_name: productData.unit?.name || null,
                unit_symbol: productData.unit?.symbol || null,
                group_name: productData.group?.name || null,
            },
            lastPurchase: lastPurchase || null,
            sales: saleRows,
            salesSummary: {
                count: saleRows.length,
                totalSoldQty,
                totalSalesAmount,
            },
        };
    });

    ipcMain.handle('get-product-model-rules', async () => {
        requireSession();
        try {
            const { data, error } = await supabase
                .from('product_model_rules')
                .select('*, stock_group:stock_groups(id,name)')
                .order('id', { ascending: true });
            if (error) throw error;
            return data || [];
        } catch (err: any) {
            console.warn('[product_model_rules] Failed with join, falling back to simple select:', err?.message || err);
            const { data, error } = await supabase
                .from('product_model_rules')
                .select('*')
                .order('id', { ascending: true });
            if (error) return [];
            return data || [];
        }
    });

    ipcMain.handle('get-product-origins', async () => {
        requireSession();
        const { data, error } = await supabase
            .from('product_origins')
            .select('*')
            .order('name', { ascending: true });
        if (error) throw error;
        return data || [];
    });

    ipcMain.handle('save-product-origin', async (_e, origin: any) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        const name = String(origin.name || '').trim();
        const originKey = String(origin.originKey || name)
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '');
        if (!name || !originKey) throw new Error('Origin name is required.');

        const payload = {
            name,
            origin_key: originKey,
            requires_superadmin: !!origin.requiresSuperadmin,
            is_active: origin.isActive !== false,
            company_id: 1,
            updated_at: new Date().toISOString(),
        };
        const query = origin.id
            ? supabase.from('product_origins').update(payload).eq('id', origin.id)
            : supabase.from('product_origins').insert(payload);
        const { error } = await query;
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: origin.id ? 'UPDATE' : 'CREATE',
            entity_type: 'product_origin',
            entity_id: origin.id || originKey,
            description: `${origin.id ? 'Updated' : 'Created'} product origin "${name}" (${originKey})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('delete-product-origin', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        const { data: origin } = await supabase.from('product_origins').select('origin_key').eq('id', id).maybeSingle();
        if (!origin) return { success: true };

        const skuPrefix = origin.origin_key === 'IMPORTED' ? 'IMP.%' : origin.origin_key === 'LOCAL' ? 'LOC.%' : '';
        const [{ count: productCount }, { count: ruleCount }] = await Promise.all([
            skuPrefix
                ? supabase.from('products').select('id', { count: 'exact', head: true }).ilike('sku', skuPrefix)
                : Promise.resolve({ count: 0 }),
            supabase.from('product_model_rules').select('id', { count: 'exact', head: true }).eq('origin_type', origin.origin_key),
        ]);
        if ((productCount || 0) > 0 || (ruleCount || 0) > 0) {
            throw new Error('This origin is already used by products or model rules. Disable it instead of deleting.');
        }

        const { error } = await supabase.from('product_origins').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'product_origin',
            entity_id: id,
            description: `Deleted product origin #${id} (${origin.origin_key})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('save-product-model-rule', async (_e, rule: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const payload = {
            name: rule.name,
            origin_type: rule.originType || 'LOCAL',
            origin_code: rule.originCode,
            stock_group_id: rule.stockGroupId ? Number(rule.stockGroupId) : null,
            group_code: rule.groupCode,
            batch_sequence: Number(rule.batchSequence) || 1,
            serial_padding: Number(rule.serialPadding) || 4,
            is_active: rule.isActive !== false,
            is_customizable: !!rule.isCustomizable,
            company_id: 1,
            updated_at: new Date().toISOString(),
        };
        const query = rule.id
            ? supabase.from('product_model_rules').update(payload).eq('id', rule.id)
            : supabase.from('product_model_rules').insert(payload);
        const { error } = await query;
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: rule.id ? 'UPDATE' : 'CREATE',
            entity_type: 'product_model_rule',
            entity_id: rule.id || rule.name,
            description: `${rule.id ? 'Updated' : 'Created'} product model rule "${rule.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('delete-product-model-rule', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('product_model_rules').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: 'DELETE',
            entity_type: 'product_model_rule',
            entity_id: id,
            description: `Deleted product model rule #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('get-product-attributes', async () => {
        requireSession();
        const { data, error } = await supabase.from('product_attributes').select('*').order('name');
        if (error) throw error;
        return data || [];
    });

    ipcMain.handle('save-product-attribute', async (_e, attribute: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const payload = {
            name: attribute.name,
            input_type: attribute.inputType || 'text',
            options: attribute.options || [],
            unit: attribute.unit || null,
            is_active: attribute.isActive !== false,
            company_id: 1,
            updated_at: new Date().toISOString(),
        };
        const query = attribute.id
            ? supabase.from('product_attributes').update(payload).eq('id', attribute.id)
            : supabase.from('product_attributes').insert(payload);
        const { error } = await query;
        if (error) throw error;
        await writeAuditLog({
            module: 'Inventory',
            action: attribute.id ? 'UPDATE' : 'CREATE',
            entity_type: 'product_attribute',
            entity_id: attribute.id || attribute.name,
            description: `${attribute.id ? 'Updated' : 'Created'} product attribute "${attribute.name}"`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('get-damaged-goods', async () => {
        requireSession();
        const { data, error } = await supabase
            .from('damaged_goods')
            .select('*, product:products(id,name,sku,quantity,unit:units(symbol,name),group:stock_groups(name)), requisition:purchase_requisitions(id,requisition_number,status)')
            .order('created_at', { ascending: false });
        if (error) {
            if (isMissingSchemaError(error)) return [];
            throw toError(error, 'Failed to fetch damaged goods.');
        }
        return (data || []).map((row: any) => ({
            ...row,
            product_name: row.product?.name || 'Unknown Product',
            product_code: row.product?.sku || '',
            unit_symbol: row.product?.unit?.symbol || row.product?.unit?.name || '',
            usable_stock: row.product?.quantity || 0,
        }));
    });

    ipcMain.handle('create-damaged-goods', async (_e, payload: any) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase();
        const canManage = role === 'superadmin' || role === 'admin' || !!session.permissions?.['manage_damaged_goods'] || !!session.permissions?.['canManageDamaged'];
        if (!canManage) {
            throw new Error('You do not have permission to transfer stock to damaged goods.');
        }
        const actorName = session.fullName || session.username;
        const productId = Number(payload?.productId);
        const quantity = Number(payload?.quantity);
        if (!Number.isInteger(productId) || productId <= 0 || !Number.isFinite(quantity) || quantity <= 0) {
            throw new Error('Product and a valid positive damaged quantity are required.');
        }

        const sourceType = payload.sourceRequisitionId ? 'PURCHASE_RECEIPT' : 'MANUAL';
        if (sourceType === 'MANUAL') {
            const { data: product, error: productError } = await supabase.from('products').select('quantity').eq('id', productId).maybeSingle();
            if (productError) throw productError;
            const currentQty = Number(product?.quantity || 0);
            if (quantity > currentQty) throw new Error('Damaged quantity cannot exceed current usable stock.');
            const { error: stockError } = await supabase.from('products').update({ quantity: currentQty - quantity }).eq('id', productId);
            if (stockError) throw stockError;
        }

        const { data, error } = await supabase.from('damaged_goods').insert({
            product_id: productId,
            source_requisition_id: payload.sourceRequisitionId || null,
            source_type: sourceType,
            quantity,
            status: 'DAMAGED',
            damage_notes: payload.notes || null,
            reported_by_name: actorName,
            company_id: 1,
        }).select('id').single();
        if (error) throw error;
        await checkLowStockForProduct(productId);

        if (payload.sourceRequisitionId) {
            await recordPurchaseRequisitionHistory({
                requisitionId: payload.sourceRequisitionId,
                toStatus: 'RECEIVED',
                action: 'DAMAGED_GOODS_RECORDED',
                remarks: `${quantity} damaged item(s) recorded during receipt.`,
                newValue: { productId, quantity, notes: payload.notes || null },
                performedByName: actorName,
            });
        }

        return { success: true, id: data.id };
    });

    ipcMain.handle('update-damaged-goods-status', async (_e, id: number, status: string, payload?: any) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase();
        const canManage = role === 'superadmin' || role === 'admin' || !!session.permissions?.['manage_damaged_goods'] || !!session.permissions?.['canManageDamaged'];
        if (!canManage) {
            throw new Error('You do not have permission to update damaged goods.');
        }
        const actorName = session.fullName || session.username;
        const nextStatus = String(status || '').toUpperCase();
        if (!['IN_REPAIR', 'REPAIRED', 'WRITTEN_OFF'].includes(nextStatus)) throw new Error('Invalid damaged goods status.');

        const { data: before, error: fetchError } = await supabase
            .from('damaged_goods')
            .select('*')
            .eq('id', id)
            .maybeSingle();
        if (fetchError) throw fetchError;
        if (!before) throw new Error('Damaged goods record not found.');

        const currentStatus = String(before.status || '').toUpperCase();
        if (currentStatus === nextStatus) {
            return { success: true };
        }
        const allowedTransitions: Record<string, Set<string>> = {
            DAMAGED: new Set(['IN_REPAIR', 'REPAIRED', 'WRITTEN_OFF']),
            IN_REPAIR: new Set(['REPAIRED', 'WRITTEN_OFF']),
        };
        if (!allowedTransitions[currentStatus]?.has(nextStatus)) {
            throw new Error(`Invalid damaged goods transition from ${currentStatus || 'UNKNOWN'} to ${nextStatus}.`);
        }

        const now = new Date().toISOString();
        const updatePayload: any = {
            status: nextStatus,
            updated_at: now,
        };

        if (nextStatus === 'IN_REPAIR') {
            updatePayload.repair_started_at = now;
            updatePayload.repair_notes = payload?.notes || before.repair_notes || null;
            updatePayload.repaired_by_name = actorName;
        }

        if (nextStatus === 'REPAIRED') {
            updatePayload.repaired_at = now;
            updatePayload.repair_notes = payload?.notes || before.repair_notes || null;
            updatePayload.repaired_by_name = actorName;
        }

        if (nextStatus === 'WRITTEN_OFF') {
            updatePayload.written_off_at = now;
            updatePayload.write_off_notes = payload?.notes || null;
            updatePayload.written_off_by_name = actorName;
        }

        const { data: transitioned, error } = await supabase
            .from('damaged_goods')
            .update(updatePayload)
            .eq('id', id)
            .eq('status', before.status)
            .select('id')
            .maybeSingle();
        if (error) throw error;
        if (!transitioned) {
            throw new Error('Damaged goods status was already updated.');
        }

        if (nextStatus === 'REPAIRED') {
            const qtyToRestore = Number(before.quantity || 0);
            if (qtyToRestore > 0 && before.product_id) {
                const { error: incErr } = await supabase.rpc('increment_product_qty', {
                    p_id: before.product_id,
                    qty: qtyToRestore,
                });
                if (incErr) {
                    const isMissingRpc = incErr.code === 'PGRST202' || incErr.code === '42883' || /Could not find the function.*increment_product_qty/i.test(String(incErr.message || ''));
                    if (!isMissingRpc) throw incErr;
                    const { data: product, error: productError } = await supabase.from('products').select('quantity').eq('id', before.product_id).maybeSingle();
                    if (productError) throw productError;
                    const newQty = Number(product?.quantity || 0) + qtyToRestore;
                    const { error: stockError } = await supabase.from('products').update({ quantity: newQty }).eq('id', before.product_id);
                    if (stockError) throw stockError;
                }
                await checkLowStockForProduct(before.product_id);
            }
        }
        return { success: true };
    });

    ipcMain.handle('delete-product-attribute', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const { error } = await supabase.from('product_attributes').delete().eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('delete-product', async (_e, id: number, _performedByName?: string, _userRole?: string) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Immediate stashing is restricted. Please request product deletion approval.');
        }
        const actor = session.fullName || session.username || 'admin';
        const { error } = await supabase
            .from('products')
            .update({
                status: 'STASHED',
                is_active: false,
                deletion_status: 'APPROVED',
                deletion_approved_by: actor,
                deletion_approved_at: new Date().toISOString(),
                deletion_notes: 'Archived directly by administrative authority.'
            })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('request-product-deletion', async (_e, id: number, _performedByName?: string, notes?: string) => {
        const session = requireSession();
        const actor = session.fullName || session.username || 'unknown-user';
        const { error } = await supabase
            .from('products')
            .update({
                deletion_status: 'PENDING_APPROVAL',
                deletion_requested_by: actor,
                deletion_requested_at: new Date().toISOString(),
                deletion_notes: notes || ''
            })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('approve-product-deletion', async (_e, id: number, _performedByName?: string) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Only administrators can approve product deletion.');
        }
        const actor = session.fullName || session.username || 'admin';
        const { error } = await supabase
            .from('products')
            .update({
                status: 'STASHED',
                is_active: false,
                deletion_status: 'APPROVED',
                deletion_approved_by: actor,
                deletion_approved_at: new Date().toISOString()
            })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('reject-product-deletion', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Only administrators can reject product deletion.');
        }
        const { error } = await supabase
            .from('products')
            .update({
                deletion_status: 'REJECTED'
            })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('restore-product', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Only administrators can restore products.');
        }
        const { error } = await supabase
            .from('products')
            .update({
                status: 'ACTIVE',
                is_active: true,
                deletion_status: 'NONE',
                deletion_requested_by: null,
                deletion_requested_at: null,
                deletion_approved_by: null,
                deletion_approved_at: null,
                deletion_notes: null
            })
            .eq('id', id);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('get-product-price-history', async () => {
        requireSession();
        const { data, error } = await supabase.from('product_price_history').select('*, products(name, sku)').order('created_at', { ascending: false });
        if (error) {
            if (isMissingSchemaError(error)) return [];
            throw toError(error, 'Failed to fetch product price history.');
        }
        return data || [];
    });

    ipcMain.handle('search-products-detailed', async (_e, query: string) => {
        requireSession();
        if (!query || query.trim().length < 1) return [];
        const q = quotePostgrestValue(`%${query.trim()}%`);
        const { data, error } = await supabase
            .from('products')
            .select('*, unit:units(symbol), group:stock_groups(name)')
            .neq('status', 'STASHED')
            .or(`name.ilike.${q},sku.ilike.${q},category.ilike.${q}`)
            .order('name') // Added consistent ordering
            .limit(50);    // Increased limit for better selection
        if (error) throw error;
        return decryptRows(data || []).map((p: any) => ({
            ...p,
            unit_symbol: p.unit?.symbol || null,
            group_name: p.group?.name || null
        }));
    });

    // ═══ BILLING / POS ═══════════════════════════════════════════════════════════

    ipcMain.handle('search-billing-customers', async (_e, query: string) => {
        requireSession();
        // Try cache first for instant response
        const cached = cache.search('billing_customers', ['name', 'phone'], query);
        if (cached) return cached.slice(0, 15);
        // Cache miss — fall back to Supabase (data comes back encrypted, decrypt it)
        const q = quotePostgrestValue(`%${(query || '').trim()}%`);
        const { data } = await supabase.from('billing_customers').select('*').or(`phone.ilike.${q},name.ilike.${q}`).order('name').limit(15);
        return decryptRows(data || []);
    });

    ipcMain.handle('create-billing-customer', async (_e, customer) => {
        requireSession();
        const { name, phone, email, address } = customer || {};

        // If phone provided, try upsert by phone
        if (phone) {
            // Check if already exists by phone
            const { data: existing } = await supabase
                .from('billing_customers')
                .select('*')
                .eq('phone', phone)
                .maybeSingle();

            if (existing) {
                // Update info and return existing record (address is PII — encrypt it)
                const updates = {
                    name: name || existing.name,
                    email: email || existing.email,
                    address: address ? encryptField(address) : existing.address,
                };
                await supabase.from('billing_customers').update(updates).eq('id', existing.id);
                const updated = { ...existing, ...updates };
                cache.updateOne('billing_customers', (r: any) => r.id === existing.id, updates);
                return { ...updated, address: address || decryptField(existing.address) };
            }
        }

        // New customer — do a real synchronous insert to get the actual ID back
        // name/phone/email stay plaintext (SKIP_KEYS) so they remain searchable.
        // address is PII — encrypt it to match mobile app behaviour.
        const payload = {
            name: name || 'Walk-in',
            phone: phone || null,
            email: email || null,
            address: address ? encryptField(address) : null,
        };
        const { data: inserted, error } = await supabase
            .from('billing_customers')
            .insert(payload)
            .select('*')
            .single();

        if (error || !inserted) {
            console.error('[create-billing-customer] Insert error:', error);
            // Fall back — return a minimal object so billing continues
            return { ...payload, id: null, address: address || null };
        }

        // Return with plaintext address so the UI doesn't show ciphertext
        const insertedWithPlain = { ...inserted, address: address || null };
        // Update cache
        cache.addOne('billing_customers', insertedWithPlain);

        // Mirror new customer to Supabase Cloud so that when a subsequent bill
        // is written with this customer_id, Supabase's foreign key constraint (bills_customer_id_fkey)
        // is guaranteed to be satisfied!
        (async () => {
            try {
                const { supabase: sbClient } = getDbClients();
                if (sbClient && inserted?.id) {
                    await sbClient.from('billing_customers').upsert(inserted, { onConflict: 'id' });
                }
            } catch (mirrorErr) {
                console.warn('[create-billing-customer] Async Supabase mirror deferral:', mirrorErr);
            }
        })();

        // Broadcast so ledger list refreshes
        const { BrowserWindow } = require('electron');
        BrowserWindow.getAllWindows().forEach((win: any) => win.webContents.send('data-updated', 'billing_customers'));
        return insertedWithPlain;
    });


    // Bounded idempotency registry for create-bill to prevent double-click / retry duplicates
    const recentBillSubmissions = new Map<string, { invoice_number: string; createdAt: number }>();

    ipcMain.handle('create-bill', async (_e, billData) => {
        const session = requireSession();
        const billRole = (session.role || '').toLowerCase().trim();
        const explicitWriteBill = session.permissions?.['write_bill'] ?? session.permissions?.['create_bill'] ?? session.permissions?.['manage_billing'];
        const isRestrictedRoleForBill = ['auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'factory', 'make_factory_manager'].includes(billRole);
        if (!isSessionAdminOrSuper(session) && (explicitWriteBill === false || (isRestrictedRoleForBill && explicitWriteBill !== true))) {
            throw new Error('Unauthorized: Your role cannot create bills.');
        }
        const actor = session.fullName || session.username || 'Admin';
        const { customer_id, items, shipping } = billData || {};
        const validatedBillFields = await buildSchemaSafeBillFields(supabase, billData || {});

        // Validate item quantities up-front so invalid rows never enqueue partial graphs or bad stock decrements
        if (Array.isArray(items)) {
            for (const item of items) {
                const qty = Number(item?.quantity);
                if (!Number.isFinite(qty) || qty <= 0) {
                    throw new Error(`Invalid item quantity for "${item?.product_name || item?.product_id || 'item'}": quantity must be a positive number.`);
                }
            }
        }

        const rawIdempotencyKey = typeof billData?.client_request_id === 'string' && billData.client_request_id.trim()
            ? billData.client_request_id.trim()
            : (typeof billData?.idempotency_key === 'string' && billData.idempotency_key.trim()
                ? billData.idempotency_key.trim()
                : '');
        const scopedIdempotencyKey = rawIdempotencyKey ? `${session.userId}:${rawIdempotencyKey}` : '';
        if (scopedIdempotencyKey) {
            const nowMs = Date.now();
            for (const [k, entry] of recentBillSubmissions.entries()) {
                if (nowMs - entry.createdAt > 15 * 60 * 1000) recentBillSubmissions.delete(k);
            }
            const existing = recentBillSubmissions.get(scopedIdempotencyKey);
            if (existing) {
                return { success: true, invoice_number: existing.invoice_number, queued: true, deduplicated: true };
            }
        }

        const now = new Date();
        const dateStr = now.getFullYear().toString() +
            String(now.getMonth() + 1).padStart(2, '0') +
            String(now.getDate()).padStart(2, '0');

        // Generate collision-resistant local invoice number using timestamp + random entropy
        const seq = String(Date.now() % 100000).padStart(5, '0');
        const rand = String(Math.floor(Math.random() * 900) + 100);
        const phoneLast4 = String(customer_id || '0').slice(-4).padStart(4, '0');
        const invoiceNumber = `${dateStr}-${phoneLast4}-${seq}${rand}`;

        const billRow = {
            invoice_number: invoiceNumber,
            customer_id,
            billed_by: actor,
            ...validatedBillFields,
            platform: 'desktop',
        };
        const grand_total = validatedBillFields.grand_total;

        // ── Single Authoritative Durable Operation Graph for Create-Bill ─────
        const billGraphOps: any[] = [];

        // 1. Authoritative Bill Operation
        const billOpId = `bill_${invoiceNumber}`;
        billGraphOps.push({
            id: billOpId,
            table: 'bills',
            operation: 'insert',
            data: billRow,
            upsertConflict: 'invoice_number',
            metadata: { invoiceNumber, actor },
            onSuccess: () => {
                // UI refresh signals only — no side effects created in transient memory!
                try {
                    BrowserWindow.getAllWindows().forEach(win => {
                        if (!win.isDestroyed()) {
                            win.webContents.send('data-updated', 'bills');
                            win.webContents.send('data-updated', 'bill_items');
                            win.webContents.send('data-updated', 'bill_shipping');
                        }
                    });
                } catch { }
            }
        });

        // 2. Authoritative Child Bill Items
        if (items && items.length > 0) {
            const itemsOpId = `bill_items_${invoiceNumber}`;
            const billItems = items.map((item: any) => ({
                bill_id: null, // Resolved per destination from billOpId by resolveDependentPayload
                product_id: item.product_id,
                product_name: item.product_name,
                sku: item.sku || '',
                quantity: item.quantity,
                cost_price: Number(item.cost_price || item.item_cost_price || 0),
                mrp: item.mrp,
                discount_pct: item.discount_pct || 0,
                discount_amt: item.discount_amt || 0,
                price: item.price,
                notes: item.notes || null,
                customization: item.customization || {},
            }));

            billGraphOps.push({
                id: itemsOpId,
                table: 'bill_items',
                operation: 'insert',
                data: billItems,
                dependencyOpId: billOpId,
                metadata: { invoiceNumber }
            });

            // 3. Authoritative Customized Orders (make_orders)
            items.forEach((item: any, idx: number) => {
                const cust = item.customization;
                if (cust && typeof cust === 'object' && Object.keys(cust).length > 0) {
                    const descDetails = Object.entries(cust)
                        .map(([k, v]) => `${k}: ${v}`)
                        .join(', ');
                    const costP = Number(item.cost_price || item.item_cost_price || 0);
                    const saleP = Number(item.sale_price || item.price || item.mrp || 0);

                    const orderOpId = `make_order_${invoiceNumber}_${idx}`;
                    billGraphOps.push({
                        id: orderOpId,
                        table: 'make_orders',
                        operation: 'insert',
                        data: {
                            furniture_name: item.product_name || 'Custom Furniture',
                            description: `Customized order linked to Invoice ${invoiceNumber}. Attributes: ${descDetails}`,
                            quantity: Number(item.quantity) || 1,
                            designer_name: actor,
                            status: saleP > 0 ? 'Pricing Done' : 'Awaiting Pricing',
                            priority: 'Normal',
                            bill_id: null, // Resolved from billOpId
                            cost_price: costP,
                            sale_price: saleP > 0 ? saleP : null,
                            custom_price: saleP,
                            custom_details: cust
                        },
                        dependencyOpId: billOpId,
                        metadata: { invoiceNumber, itemIndex: idx }
                    });
                }
            });

            // 4. Authoritative Inventory Decrement & Durable MySQL Stock Sync
            items.forEach((item: any, idx: number) => {
                if (item.product_id && item.quantity) {
                    const pId = Number(item.product_id);
                    const qty = Number(item.quantity || 0);
                    const stockOpId = `stock_dec_${invoiceNumber}_${pId}_${idx}`;
                    const mysqlSyncOpId = `mysql_stock_sync_${invoiceNumber}_${pId}_${idx}`;

                    // Database stock decrement
                    billGraphOps.push({
                        id: stockOpId,
                        table: 'inventory_decrement',
                        operation: 'custom',
                        data: {
                            product_id: pId,
                            quantity: qty,
                            invoice_number: invoiceNumber
                        },
                        dependencyOpId: billOpId,
                        metadata: { invoiceNumber, product_id: pId, quantity: qty }
                    });

                    // Durable MySQL stock sync & low stock check as a dependent outbox operation!
                    billGraphOps.push({
                        id: mysqlSyncOpId,
                        table: 'mysql_stock_sync',
                        operation: 'custom',
                        data: {
                            product_id: pId,
                            quantity: qty,
                            invoice_number: invoiceNumber,
                            sync_id: mysqlSyncOpId
                        },
                        dependencyOpId: stockOpId,
                        metadata: { invoiceNumber, product_id: pId, quantity: qty }
                    });
                }
            });
        }

        // 5. Authoritative Shipping (bill_shipping)
        if (shipping && shipping.ship_to_name && shipping.ship_to_address) {
            const shippingOpId = `shipping_${invoiceNumber}`;
            const shippingPayload = {
                bill_id: null, // Resolved from billOpId
                invoice_number: invoiceNumber,
                ship_to_name: shipping.ship_to_name,
                ship_to_address: shipping.ship_to_address,
                ship_to_phone: shipping.ship_to_phone || '',
                ship_from_name: shipping.ship_from_name || '',
                ship_from_address: shipping.ship_from_address || '',
                shipping_charge: shipping.shipping_charge || 0,
                updated_by: actor,
                status: 'pending_payment'
            };

            billGraphOps.push({
                id: shippingOpId,
                table: 'bill_shipping',
                operation: 'insert',
                data: shippingPayload,
                upsertConflict: 'bill_id',
                dependencyOpId: billOpId,
                metadata: { invoiceNumber }
            });

            // 6. Authoritative Initial Shipping Status Log
            const shippingLogOpId = `shipping_log_${invoiceNumber}`;
            billGraphOps.push({
                id: shippingLogOpId,
                table: 'shipping_status_log',
                operation: 'insert',
                data: {
                    shipment_id: null, // Resolved from shippingOpId
                    bill_id: null,
                    status: 'pending_payment',
                    note: 'Shipping order created',
                    updated_by: actor,
                    updated_by_role: session.role || 'cashier'
                },
                dependencyOpId: shippingOpId,
                metadata: { invoiceNumber }
            });
        }

        // Atomically commit full bill graph into durable SQLite outbox
        enqueueGraph(billGraphOps);

        if (scopedIdempotencyKey) {
            if (recentBillSubmissions.size >= 500) {
                const oldestKey = recentBillSubmissions.keys().next().value;
                if (oldestKey) recentBillSubmissions.delete(oldestKey);
            }
            recentBillSubmissions.set(scopedIdempotencyKey, { invoice_number: invoiceNumber, createdAt: Date.now() });
        }

        await writeAuditLog({
            module: 'Billing',
            action: 'CREATE',
            entity_type: 'bill',
            entity_id: invoiceNumber,
            description: `Created bill ${invoiceNumber} (Total: ${grand_total})`,
            performed_by: actor,
        });

        // Return success immediately — bill is queued for background save
        return { success: true, invoice_number: invoiceNumber, queued: true };
    });

    ipcMain.handle('get-bills', async () => {
        requireSession();
        const { data, error } = await supabase
            .from('bills')
            .select('*, customer:billing_customers(name,phone)')
            .order('created_at', { ascending: false });

        if (error) throw error;

        return (data || []).map((b: any) => {
            const dec = decryptObject(b);
            const custName  = b.customer?.name  ? decryptField(b.customer.name)  : (dec.customer_name || 'Walk-in Customer');
            const custPhone = b.customer?.phone ? decryptField(b.customer.phone) : (dec.customer_phone || '');
            return { ...dec, customer_name: custName, customer_phone: custPhone };
        });
    });


    ipcMain.handle('get-bill-details', async (_e, billId: number) => {
        requireSession();
        const { data: bill } = await supabase.from('bills').select('*, customer:billing_customers(name,phone,email,address)').eq('id', billId).maybeSingle();
        if (!bill) return null;
        const { data: items } = await supabase.from('bill_items').select('*, product:products(image_path)').eq('bill_id', billId);
        const decBill = decryptObject(bill);
        const decItems = decryptRows(items || []);
        
        // Decrypt nested customer fields
        const cust = bill.customer || {};
        return { 
            ...decBill, 
            customer_name: decryptField(cust.name) || null, 
            customer_phone: decryptField(cust.phone) || null, 
            customer_email: decryptField(cust.email) || null, 
            customer_address: decryptField(cust.address) || null, 
            items: decItems.map((i: any) => ({ ...i, image_path: i.product?.image_path || null })) 
        };
    });

    ipcMain.handle('delete-bill', async (_e, { billId, reason }: { billId: number; reason?: string; deletedBy?: string }) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;

        // 1. Fetch bill and items to restore stock
        const { data: bill } = await supabase.from('bills').select('*').eq('id', billId).maybeSingle();
        if (!bill) throw new Error('Bill not found');
        
        const { data: items } = await supabase.from('bill_items').select('*').eq('bill_id', billId);
        
        // 2. Add to audit log first
        await supabase.from('bill_audit').insert({
            bill_id: billId,
            field_changed: 'DELETED',
            old_value: bill.invoice_number,
            new_value: reason || 'User requested deletion',
            changed_by: actor
        });

        // 3. Delete items and bill BEFORE restoring stock so a failed deletion cannot inflate inventory
        const { error: itemsDeleteError } = await supabase.from('bill_items').delete().eq('bill_id', billId);
        if (itemsDeleteError) throw itemsDeleteError;
        const { error } = await supabase.from('bills').delete().eq('id', billId);
        if (error) throw error;

        // 4. Restore stock after authoritative bill deletion succeeds
        if (items && items.length > 0) {
            for (const i of items) {
                const pId = Number(i.product_id);
                const qty = Number(i.quantity || 0);
                if (Number.isFinite(pId) && pId > 0 && Number.isFinite(qty) && qty > 0) {
                    try {
                        const { error: restoreErr } = await supabase.rpc('increment_product_qty', { p_id: pId, qty });
                        if (restoreErr) {
                            console.error('Failed to restore stock for product', pId, restoreErr);
                        }
                    } catch (err) {
                        console.error('Failed to restore stock for product', pId, err);
                    }
                }
            }
        }
        await writeAuditLog({
            module: 'Billing',
            action: 'DELETE',
            entity_type: 'bill',
            entity_id: billId,
            description: `Deleted bill ${bill.invoice_number}: ${reason || 'User requested deletion'}`,
            performed_by: actor,
        });
        return { success: true };
    });

    ipcMain.handle('get-customer-bills', async (_e, customerId: number) => {
        requireSession();
        const { data, error } = await supabase
            .from('bills')
            .select('id, invoice_number, grand_total, created_at')
            .eq('customer_id', customerId)
            .order('created_at', { ascending: false })
            .limit(20);
        if (error) throw error;
        return (data || []).map(b => decryptObject(b));
    });

    ipcMain.handle('update-bill', async (_e, billData: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['alter_bill']) {
            throw new Error('Unauthorized: Admin access or alter_bill permission required');
        }
        const actor = session.fullName || session.username || 'Admin';
        const { bill_id, items } = billData || {};
        const validatedBillFields = await buildSchemaSafeBillFields(supabase, billData || {});
        const { subtotal, grand_total } = validatedBillFields;
        const { data: oldBill } = await supabase.from('bills').select('*').eq('id', bill_id).maybeSingle();
        if (!oldBill) return { success: false, error: 'Bill not found' };
        
        const { data: oldItems } = await supabase.from('bill_items').select('*').eq('bill_id', bill_id);
        
        // Audit
        const auditRows: any[] = [];
        if (Math.abs(oldBill.subtotal - subtotal) > 0.01) auditRows.push({ bill_id, field_changed: 'subtotal', old_value: String(oldBill.subtotal), new_value: String(subtotal), changed_by: actor });
        if (Math.abs(oldBill.grand_total - grand_total) > 0.01) auditRows.push({ bill_id, field_changed: 'grand_total', old_value: String(oldBill.grand_total), new_value: String(grand_total), changed_by: actor });
        
        if (Array.isArray(items)) {
            for (const item of items) {
                const qty = Number(item?.quantity);
                if (!Number.isFinite(qty) || qty <= 0) {
                    throw new Error(`Invalid item quantity for "${item?.product_name || item?.product_id || 'item'}": quantity must be a positive number.`);
                }
            }
        }

        // Encrypt audit rows BEFORE mutating bills/items/stock so missing encryption key fails closed cleanly
        const encAudit = auditRows.length ? auditRows.map(encryptObject) : [];
        // BUG-09: Do NOT encrypt update payload — original create-bill stores bills plaintext.
        // Encrypting here would store ciphertext in columns that are read back as plain numbers.
        const updates = { 
            ...validatedBillFields,
            is_altered: true 
        };
        const { error: updBillError } = await supabase.from('bills').update(updates).eq('id', bill_id);
        if (updBillError) throw toError(updBillError, 'Failed to update bill.');
        
        // Replace items — check errors strictly before touching stock so failed updates never corrupt inventory
        const { error: delItemsError } = await supabase.from('bill_items').delete().eq('bill_id', bill_id);
        if (delItemsError) throw toError(delItemsError, 'Failed to clear existing bill items.');
        if (items && items.length) {
            const newItems = items.map((i: any) => ({ 
                bill_id, 
                product_id: i.product_id, 
                product_name: i.product_name, 
                sku: i.sku || '', 
                quantity: i.quantity, 
                cost_price: Number(i.cost_price || 0),
                mrp: i.mrp, 
                discount_pct: i.discount_pct || 0, 
                discount_amt: i.discount_amt || 0, 
                price: i.price,
                notes: i.notes || null,
                customization: i.customization || {}
            }));
            const { error: insItemsError } = await supabase.from('bill_items').insert(newItems);
            if (insItemsError) throw toError(insItemsError, 'Failed to save updated bill items.');
        }

        // Apply net inventory delta per product_id (newQty - oldQty) only after bill + items commit cleanly.
        const oldQtyByProduct = new Map<number, number>();
        for (const oi of (oldItems || [])) {
            const pId = Number(oi.product_id);
            const qty = Number(oi.quantity || 0);
            if (Number.isFinite(pId) && pId > 0 && Number.isFinite(qty) && qty > 0) {
                oldQtyByProduct.set(pId, (oldQtyByProduct.get(pId) || 0) + qty);
            }
        }
        const newQtyByProduct = new Map<number, number>();
        for (const ni of (items || [])) {
            const pId = Number(ni.product_id);
            const qty = Number(ni.quantity || 0);
            if (Number.isFinite(pId) && pId > 0 && Number.isFinite(qty) && qty > 0) {
                newQtyByProduct.set(pId, (newQtyByProduct.get(pId) || 0) + qty);
            }
        }
        const affectedProducts = new Set<number>([...oldQtyByProduct.keys(), ...newQtyByProduct.keys()]);
        const alterationBatchId = `bill_alter_${bill_id}_${Date.now()}`;
        for (const pId of affectedProducts) {
            const delta = (newQtyByProduct.get(pId) || 0) - (oldQtyByProduct.get(pId) || 0);
            if (delta === 0) continue;
            try {
                if (delta > 0) {
                    const { error: decErr } = await supabase.rpc('apply_inventory_decrement', {
                        p_operation_id: `${alterationBatchId}_p${pId}`,
                        p_product_id: pId,
                        p_quantity: Math.round(delta),
                    });
                    if (decErr) {
                        const isMissingRpc = decErr.code === 'PGRST202' || decErr.code === '42883' || /Could not find the function.*apply_inventory_decrement/i.test(String(decErr.message || ''));
                        if (isMissingRpc) {
                            const { data: prod } = await supabase.from('products').select('quantity').eq('id', pId).maybeSingle();
                            if (prod) {
                                const currentQty = Number(prod.quantity || 0);
                                await supabase.from('products').update({ quantity: Math.max(0, currentQty - delta) }).eq('id', pId);
                            }
                        } else {
                            console.error('[update-bill stock decrement failed]:', decErr);
                        }
                    }
                    await checkLowStockForProduct(pId);
                } else {
                    const { error: incErr } = await supabase.rpc('increment_product_qty', {
                        p_id: pId,
                        qty: Math.abs(delta),
                    });
                    if (incErr) {
                        console.error('[update-bill stock restore failed]:', incErr);
                    }
                }
            } catch (e) {
                console.error('[update-bill stock update failed]:', e);
            }
        }
        
        // Insert audit records if any
        if (encAudit.length) {
            await supabase.from('bill_audit').insert(encAudit);
        }

        await writeAuditLog({
            module: 'Billing',
            action: 'UPDATE',
            entity_type: 'bill',
            entity_id: bill_id,
            description: `Updated bill #${bill_id}`,
            performed_by: actor,
        });

        // Broadcast to trigger silent UI auto-refresh
        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) win.webContents.send('data-updated', 'bills');
            });
        } catch { }

        return { success: true };
    });

    ipcMain.handle('get-bill-audit', async (_e, billId: number) => {
        requireSession();
        const { data } = await supabase.from('bill_audit').select('*').eq('bill_id', billId).order('changed_at', { ascending: false });
        return decryptRows(data || []);
    });

    // ═══ CUSTOMER LEDGER ══════════════════════════════════════════════════════════

    ipcMain.handle('get-customer-ledger-list', async (_e, _opts?: any) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const seeAll = isAdmin || !!session.permissions?.['see_all_customers'] || !!session.permissions?.['canSeeAllCustomers'];
        const caller = session.username;

        let query = supabase.from('billing_customers').select('*').order('name');
        if (!seeAll) {
            if (!caller) return [];
            const { data: bills } = await supabase.from('bills').select('customer_id').eq('billed_by', caller).not('customer_id', 'is', null);
            const custIds = [...new Set((bills || []).map((b: any) => b.customer_id).filter(Boolean))];
            if (custIds.length === 0) return [];
            query = query.in('id', custIds);
        }
        const { data: customers, error } = await query.limit(500);
        if (error) throw error;

        const customerIds = (customers || []).map((c: any) => c.id);
        const { data: billSums } = await supabase
            .from('bills')
            .select('customer_id, grand_total')
            .in('customer_id', customerIds.length ? customerIds : [-1]);
        const { data: paymentSums } = await supabase
            .from('customer_payments')
            .select('customer_id, amount, payment_type')
            .in('customer_id', customerIds.length ? customerIds : [-1]);

        return (customers || []).map((c: any) => {
            const cBills = (billSums || []).filter((b: any) => b.customer_id === c.id);
            const totalBilled = cBills.reduce((s: number, b: any) => s + (b.grand_total || 0), 0);
            const cPayments = (paymentSums || []).filter((p: any) => p.customer_id === c.id);
            const totalPaid = cPayments.filter((p: any) => p.payment_type === 'CREDIT').reduce((s: number, p: any) => s + (p.amount || 0), 0);
            return {
                id: c.id,
                name: decryptField(c.name) || c.name,
                phone: decryptField(c.phone) || c.phone,
                email: decryptField(c.email) || c.email,
                address: decryptField(c.address) || c.address,
                total_bills: cBills.length,
                balance: totalBilled - totalPaid,
            };
        });
    });

    ipcMain.handle('get-customer-ledger-detail', async (_e, customerId: number) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const seeAll = isAdmin || !!session.permissions?.['see_all_customers'] || !!session.permissions?.['canSeeAllCustomers'];
        const role = (session.role || '').toLowerCase().trim();
        if (!seeAll && ['auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'factory', 'make_factory_manager'].includes(role)) {
            throw new Error('Unauthorized: You do not have permission to view customer ledgers.');
        }

        const safeCustId = Number(customerId);
        if (!seeAll) {
            const [custRes, billsRes, ownedMakeRes] = await Promise.all([
                supabase.from('billing_customers').select('*').eq('id', safeCustId).maybeSingle(),
                supabase.from('bills').select('id, invoice_number, grand_total, created_at, billed_by').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
                supabase.from('make_orders').select('*, items:make_order_items(*)').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
            ]);
            if (!custRes.data) return null;
            const myIdentitySet = new Set(
                [session.fullName, session.username]
                    .filter(Boolean)
                    .map((v) => String(v).trim().toLowerCase())
            );
            const ownsBill = (billsRes.data || []).some((b: any) =>
                myIdentitySet.has(String(b.billed_by || '').trim().toLowerCase())
            );
            const ownsMakeOrder = (ownedMakeRes.data || []).some((o: any) =>
                Number(o.salesman_id) === Number(session.userId)
            );
            const createdCustomer = myIdentitySet.has(String((custRes.data as any).created_by || '').trim().toLowerCase());
            if (!ownsBill && !ownsMakeOrder && !createdCustomer) {
                throw new Error('Unauthorized: You do not have access to this customer ledger.');
            }
        }

        const [custRes, billsRes, paymentsRes, addressesRes, exchangesRes, quotationsRes] = await Promise.all([
            supabase.from('billing_customers').select('*').eq('id', safeCustId).maybeSingle(),
            supabase.from('bills').select('id, invoice_number, grand_total, created_at, billed_by').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
            supabase.from('customer_payments').select('*').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
            supabase.from('customer_addresses').select('*').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
            supabase.from('exchange_orders').select('*').eq('customer_id', safeCustId).order('created_at', { ascending: false }),
            supabase.from('quotations').select('id, quote_number, quote_date, valid_until, company_name, customer_name, customer_mobile, customer_email, grand_total, status, created_at').order('created_at', { ascending: false }).limit(500),
        ]);

        if (quotationsRes.error) {
            console.warn('[CRM] Failed to load customer quotations:', quotationsRes.error.message);
        }

        if (!custRes.data) return null;
        const cust = custRes.data;
        const decryptedName = String(decryptField(cust.name) || cust.name || '').trim().toLowerCase();
        const decryptedPhone = String(decryptField(cust.phone) || cust.phone || '').trim();
        const decryptedEmail = String(decryptField(cust.email) || cust.email || '').trim().toLowerCase();
        const normalizePhone = (value: string) => {
            const digits = String(value || '').replace(/\D+/g, '');
            return digits.length > 10 ? digits.slice(-10) : digits;
        };
        const custPhoneNorm = normalizePhone(decryptedPhone);
        const matchedQuotations = (quotationsRes.data || [])
            .map((q: any) => decryptObject(q))
            .filter((q: any) => {
                const qPhoneNorm = normalizePhone(q.customer_mobile || '');
                if (custPhoneNorm && qPhoneNorm) {
                    return qPhoneNorm === custPhoneNorm;
                }
                const qEmail = String(q.customer_email || '').trim().toLowerCase();
                if (decryptedEmail && qEmail) {
                    return qEmail === decryptedEmail;
                }
                const qName = String(q.customer_name || '').trim().toLowerCase();
                return Boolean(decryptedName && qName && qName === decryptedName && (!custPhoneNorm || !qPhoneNorm));
            })
            .slice(0, 20)
            .map((q: any) => ({
                ...q,
                quote_number: q.quote_number || q.quotation_number || '',
                quotation_number: q.quote_number || q.quotation_number || '',
            }));

        let makeQuery = supabase.from('make_orders')
            .select('*, items:make_order_items(*)')
            .order('created_at', { ascending: false });

        if (decryptedPhone) {
            makeQuery = makeQuery.or(`customer_id.eq.${safeCustId},customer_phone.eq.${quotePostgrestValue(decryptedPhone)},customer_phone.eq.${quotePostgrestValue(cust.phone)}`);
        } else {
            makeQuery = makeQuery.eq('customer_id', safeCustId);
        }
        const { data: makeOrders } = await makeQuery;

        return {
            customer: {
                ...cust,
                name: decryptField(cust.name) || cust.name,
                phone: decryptedPhone,
                email: decryptField(cust.email) || cust.email,
                address: decryptField(cust.address) || cust.address,
            },
            bills: (billsRes.data || []).map((b: any) => decryptObject(b)),
            payments: (paymentsRes.data || []).map((p: any) => decryptObject(p)),
            addresses: (addressesRes.data || []).map((a: any) => decryptObject(a)),
            exchanges: (exchangesRes.data || []).map((e: any) => decryptObject(e)),
            quotations: matchedQuotations,
            make_orders: decryptRows(makeOrders || []),
        };
    });

    ipcMain.handle('add-customer-payment', async (_e, payment: any) => {
        const session = requireSession();
        const billRole = (session.role || '').toLowerCase().trim();
        const explicitWriteBill = session.permissions?.['write_bill'] ?? session.permissions?.['create_bill'] ?? session.permissions?.['manage_billing'];
        const isRestrictedRoleForPayment = ['auditor', 'make_auditor', 'viewer', 'factory_manager', 'factory manager', 'factory', 'make_factory_manager'].includes(billRole);
        if (!isSessionAdminOrSuper(session) && (explicitWriteBill === false || (isRestrictedRoleForPayment && explicitWriteBill !== true))) {
            throw new Error('Unauthorized: Your role cannot record customer payments.');
        }
        const actor = session.fullName || session.username || 'Admin';
        const { customer_id, amount, payment_type, payment_method, note } = payment || {};
        const numCustomerId = Number(customer_id);
        const numAmount = Number(amount);
        if (!Number.isInteger(numCustomerId) || numCustomerId <= 0 || !Number.isFinite(numAmount) || numAmount <= 0) {
            throw new Error('Valid customer_id and positive amount are required');
        }
        const { data, error } = await supabase.from('customer_payments').insert({
            customer_id,
            amount: Number(amount),
            payment_type: payment_type || 'CREDIT',
            payment_method: payment_method || 'CASH',
            note: note || null,
            recorded_by: actor,
        }).select('id').single();
        if (error) throw error;
        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) win.webContents.send('data-updated', 'customer_payments');
            });
        } catch { }
        await writeAuditLog({
            module: 'CRM',
            action: 'CREATE',
            entity_type: 'customer_payment',
            entity_id: data.id,
            description: `Recorded ${payment_type || 'CREDIT'} payment of ৳${amount} for customer #${customer_id}`,
            performed_by: actor,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('add-customer-address', async (_e, addr: any) => {
        const session = requireSession();
        const { customer_id, label, address } = addr || {};
        if (!customer_id || !address) throw new Error('customer_id and address are required');
        const { data, error } = await supabase.from('customer_addresses').insert({
            customer_id,
            label: label || 'Address',
            address: encryptField(address),
        }).select('id').single();
        if (error) throw error;
        return { success: true, id: data.id };
    });

    ipcMain.handle('delete-billing-customer', async (_e, customerId: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const parsedCustomerId = Number(customerId);
        if (!Number.isInteger(parsedCustomerId) || parsedCustomerId < 1) {
            throw new Error('Valid customer ID is required.');
        }

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error('NAS primary PostgREST connection is required for customer deletion (desktop service_role keys are prohibited).');
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }

        const { error } = await nas.rpc('erp_delete_billing_customer', {
            p_session_token: opToken,
            p_customer_id: parsedCustomerId,
        });
        if (error) {
            throw new Error(formatRpcErrorMessage(error, 'Failed to delete billing customer.'));
        }

        cache.invalidate('billing_customers');
        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) win.webContents.send('data-updated', 'billing_customers');
            });
        } catch { }
        return { success: true };
    });

    // ═══ EXCHANGE ORDERS ══════════════════════════════════════════════════════════

    ipcMain.handle('create-exchange-order', async (_e, exchange: any) => {
        const session = requireSession();
        const actor = session.fullName || session.username || 'Admin';
        const { customer_id, original_bill_id, returned_items, new_items } = exchange || {};

        const returnedList = Array.isArray(returned_items) ? returned_items : [];
        const newList = Array.isArray(new_items) ? new_items : [];
        for (const item of [...returnedList, ...newList]) {
            const qty = Number(item?.quantity ?? 1);
            const amt = Number(item?.amount ?? 0);
            if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(amt) || amt < 0) {
                throw new Error('Exchange item quantity must be positive and amount must be finite non-negative.');
            }
        }

        const totalReturnValue = returnedList.reduce((s: number, i: any) => s + (Number(i.amount) || 0), 0);
        const totalNewValue = newList.reduce((s: number, i: any) => s + (Number(i.amount) || 0), 0);
        const differenceAmount = totalNewValue - totalReturnValue;

        const { data: order, error } = await supabase.from('exchange_orders').insert({
            exchange_number: '', // Trigger generates this automatically
            customer_id: customer_id || null,
            original_bill_id: original_bill_id || null,
            total_return_value: totalReturnValue,
            total_new_value: totalNewValue,
            difference_amount: differenceAmount,
            status: 'completed',
        }).select('id, exchange_number').single();
        if (error) throw error;

        const allItems = [
            ...(returned_items || []).map((i: any) => ({ ...i, exchange_id: order.id, item_type: 'RETURNED' })),
            ...(new_items || []).map((i: any) => ({ ...i, exchange_id: order.id, item_type: 'NEW' })),
        ];
        if (allItems.length > 0) {
            await supabase.from('exchange_items').insert(allItems.map((i: any) => ({
                exchange_id: i.exchange_id,
                item_type: i.item_type,
                product_id: i.product_id || null,
                product_name: i.product_name || '',
                sku: i.sku || '',
                quantity: i.quantity || 1,
                rate: i.rate || 0,
                amount: i.amount || 0,
            })));

            // Restore stock for returned items, decrement for new items
            for (const item of (returned_items || [])) {
                if (item.product_id && item.quantity) {
                    try {
                        const pId = Number(item.product_id);
                        const qty = Number(item.quantity || 0);
                        const { data: prod } = await supabase.from('products').select('quantity').eq('id', pId).maybeSingle();
                        if (prod) {
                            const newQty = Number(prod.quantity || 0) + qty;
                            await supabase.from('products').update({ quantity: newQty }).eq('id', pId);
                        }
                    } catch (e) {
                        console.error('[alter-bill restore stock failed]:', e);
                    }
                }
            }
            for (const item of (new_items || [])) {
                if (item.product_id && item.quantity) {
                    try {
                        const pId = Number(item.product_id);
                        const qty = Number(item.quantity || 0);
                        const { data: prod } = await supabase.from('products').select('quantity').eq('id', pId).maybeSingle();
                        if (prod) {
                            const newQty = Math.max(0, Number(prod.quantity || 0) - qty);
                            await supabase.from('products').update({ quantity: newQty }).eq('id', pId);
                        }
                        await checkLowStockForProduct(pId);
                    } catch (e) {
                        console.error('[alter-bill decrement stock failed]:', e);
                    }
                }
            }
        }

        await writeAuditLog({
            module: 'Billing',
            action: 'CREATE',
            entity_type: 'exchange_order',
            entity_id: order.id,
            description: `Created exchange order ${order.exchange_number} for customer #${customer_id} (Diff: ${differenceAmount})`,
            performed_by: actor,
        });

        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) win.webContents.send('data-updated', 'exchange_orders');
            });
        } catch { }
        return { success: true, id: order.id, exchange_number: order.exchange_number, difference_amount: differenceAmount };
    });

    ipcMain.handle('get-exchange-orders', async () => {
        requireSession();
        const { data, error } = await supabase
            .from('exchange_orders')
            .select('*, customer:billing_customers(name, phone), bill:bills!exchange_orders_bill_id_fkey(invoice_number)')
            .order('created_at', { ascending: false });
        if (error) throw error;
        return (data || []).map((ex: any) => ({
            ...decryptObject(ex),
            customer_name: ex.customer?.name ? decryptField(ex.customer.name) : null,
            customer_phone: ex.customer?.phone ? decryptField(ex.customer.phone) : null,
            original_invoice_number: decryptField(ex.bill?.invoice_number) || ex.bill?.invoice_number || null,
        }));
    });

    ipcMain.handle('get-exchange-details', async (_e, id: number) => {
        requireSession();
        const { data: order, error } = await supabase
            .from('exchange_orders')
            .select('*, customer:billing_customers(name, phone)')
            .eq('id', id)
            .maybeSingle();
        if (error) throw error;
        if (!order) return null;

        const { data: items } = await supabase.from('exchange_items').select('*').eq('exchange_id', id);
        return {
            ...decryptObject(order),
            customer_name: order.customer?.name ? decryptField(order.customer.name) : null,
            items: decryptRows(items || []),
        };
    });

    // ═══ PURCHASE BILLS ═══════════════════════════════════════════════════════════

    ipcMain.handle('get-purchase-bills', async () => {
        requireSession();
        const { data, error } = await supabase.from('purchase_bills').select('*, supplier:ledgers(name)').order('bill_date', { ascending: false }).order('id', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []).map((b: any) => ({ ...b, supplier_name: b.supplier?.name || null }));
    });

    ipcMain.handle('create-purchase-bill', async (_e, bill) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { billNumber, billDate, dueDate, supplierLedgerId, narration, items } = bill;
        let subtotal = 0, taxTotal = 0;
        (items || []).forEach((item: any) => { const la = (Number(item.qty) || 0) * (Number(item.rate) || 0); subtotal += la; taxTotal += la * ((Number(item.taxRate) || 0) / 100); });
        const { data: pb, error } = await supabase.from('purchase_bills').insert({ bill_number: billNumber, bill_date: billDate, due_date: dueDate || '', supplier_ledger_id: supplierLedgerId || null, narration: narration || '', subtotal, tax_total: taxTotal, grand_total: subtotal + taxTotal, company_id: 1 }).select('id').single();
        if (error) throw error;
        if ((items || []).length) {
            await supabase.from('purchase_bill_items').insert((items as any[]).map((item: any) => { const la = (Number(item.qty) || 0) * (Number(item.rate) || 0); const lt = la * ((Number(item.taxRate) || 0) / 100); return { bill_id: pb.id, product_id: item.productId || null, description: item.description || '', qty: item.qty || 0, rate: item.rate || 0, tax_rate: item.taxRate || 0, tax_amount: lt, amount: la + lt }; }));
        }
        await writeAuditLog({
            module: 'Purchase',
            action: 'CREATE',
            entity_type: 'purchase_bill',
            entity_id: pb.id,
            description: `Created purchase bill ${billNumber} (Total: ${subtotal + taxTotal})`,
            performed_by: session.fullName || session.username,
        });
        return { success: true, id: pb.id };
    });

    ipcMain.handle('delete-purchase-bill', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        await supabase.from('purchase_bill_items').delete().eq('bill_id', id);
        const { error } = await supabase.from('purchase_bills').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'Purchase',
            action: 'DELETE',
            entity_type: 'purchase_bill',
            entity_id: id,
            description: `Deleted purchase bill #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });


    // ═══ CHANGE PASSWORD ══════════════════════════════════════════════════════
    ipcMain.handle('change-password', async (_e, data: { id: number; currentPassword: string; newPassword: string }) => {
        const session = requireSession();
        const id = Number(data?.id);
        if (!isSessionSuperadmin(session) && !isSessionAdminOrSuper(session) && Number(session.userId) !== id) {
            return { success: false, error: 'Unauthorized: Cannot change another user password.' };
        }
        const currentPassword = typeof data?.currentPassword === 'string' ? data.currentPassword : '';
        const newPassword = typeof data?.newPassword === 'string' ? data.newPassword : '';
        if (!id || newPassword.length < 8) return { success: false, error: 'New password must be at least 8 characters long.' };
        if (newPassword.length > 128) return { success: false, error: 'New password must not exceed 128 characters.' };
        if (Number(session.userId) === id && !currentPassword) {
            return { success: false, error: 'Current password is required.' };
        }
        if (Number(session.userId) === id && currentPassword === newPassword) {
            return { success: false, error: 'New password must be different from your current password.' };
        }

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            return { success: false, error: 'NAS primary PostgREST connection is required to change password.' };
        }
        if (!opToken) {
            return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };
        }

        const { data: rpcData, error: rpcError } = await nas.rpc('erp_change_user_password', {
            p_session_token: opToken,
            p_target_user_id: id,
            p_current_password: currentPassword || null,
            p_new_password: newPassword,
        });
        if (rpcError || (rpcData && (rpcData as any).success === false)) {
            const errObj = rpcError || { message: (rpcData as any)?.message || (rpcData as any)?.error_code };
            return { success: false, error: formatRpcErrorMessage(errObj, 'Failed to change password.') };
        }

        const { data: safeProfile } = await supabase.from('users').select('username').eq('id', id).maybeSingle();
        const websiteSync = safeProfile?.username
            ? await publishUserToWebsite({
                operation: 'update',
                softwareUserId: id,
                username: safeProfile.username,
                password: newPassword,
            })
            : { success: true, skipped: true, message: 'Password updated on NAS; username lookup unavailable for website sync.' };

        return { success: true, websiteSync };
    });

    // Seed superadmin on first load (non-blocking)
    checkAndSeedSuperAdmin().catch(() => { });

    // ═══ SHARED PROFILE PICTURE & CENTRALIZED ACTIVITY AUDIT LOGS ═════════════
    const validateAvatarBytes = (buffer: Buffer, filename = ''): { ok: true; mime: string; ext: string } | { ok: false; error: string } => {
        if (!buffer || buffer.length === 0) return { ok: false, error: 'Please select an image file.' };
        if (buffer.length > 5 * 1024 * 1024) return { ok: false, error: 'Profile picture must be 5 MB or smaller.' };
        const extName = path.extname(String(filename || '')).replace(/^\./, '').toLowerCase();
        if (['php', 'phtml', 'js', 'html', 'htm', 'svg', 'exe', 'sh', 'bat', 'cmd', 'ps1'].includes(extName)) {
            return { ok: false, error: 'Only JPEG, PNG, and WebP images are allowed.' };
        }
        const headAscii = buffer.subarray(0, Math.min(256, buffer.length)).toString('latin1');
        if (/^\s*(<\?php|<svg|<html|<script|MZ|\x7fELF)/i.test(headAscii)) {
            return { ok: false, error: 'Invalid image content detected.' };
        }
        if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
            return { ok: true, mime: 'image/jpeg', ext: 'jpg' };
        }
        if (
            buffer.length >= 8 &&
            buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
            buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a
        ) {
            return { ok: true, mime: 'image/png', ext: 'png' };
        }
        if (
            buffer.length >= 12 &&
            buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
            buffer.subarray(8, 12).toString('ascii') === 'WEBP'
        ) {
            return { ok: true, mime: 'image/webp', ext: 'webp' };
        }
        return { ok: false, error: 'Unsupported image format. Please choose a JPEG, PNG, or WebP image.' };
    };

    ipcMain.handle('get-my-profile', async () => {
        requireSession();
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, error: 'Active server session required.' };
        const { data, error } = await nas.rpc('erp_get_my_profile', { p_session_token: opToken });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Could not load profile.') };
        return data;
    });

    ipcMain.handle('upload-my-avatar', async (_e, payload: { base64?: string; filename?: string }) => {
        const session = requireSession();
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, error: 'Active server session required to upload profile picture.' };

        const raw = String(payload?.base64 || '').replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
        const buffer = Buffer.from(raw, 'base64');
        const check = validateAvatarBytes(buffer, payload?.filename || '');
        if (!check.ok) return { success: false, error: check.error };

        const finalFilename = `user_${session.userId}_${Date.now()}.${check.ext}`;
        const candidates = getNasStorageCandidates();
        let canonicalUrl = '';

        for (const candidateUrl of candidates) {
            try {
                const formData = new FormData();
                formData.append('file', new Blob([new Uint8Array(buffer)], { type: check.mime }), finalFilename);
                const cfHeaders = isApprovedCloudflareTunnelUrl(candidateUrl) ? getCfAccessHeaders() : {};
                const response = await fetch(`${candidateUrl.replace(/\/$/, '')}/upload`, {
                    method: 'POST',
                    body: formData,
                    headers: {
                        'x-subfolder': 'avatars',
                        ...getNasStorageAuthHeaders(),
                        ...cfHeaders,
                    },
                    signal: AbortSignal.timeout(20000),
                });
                if (response.ok) {
                    const data: any = await response.json().catch(() => ({}));
                    if (data?.success) {
                        const relPath = data?.urlPath ? String(data.urlPath).replace(/^\/+/, '') : `avatars/${finalFilename}`;
                        const baseStorage = (getNasStorageUrl() || candidateUrl).replace(/\/$/, '');
                        canonicalUrl = `${baseStorage}/files/${relPath}`;
                        break;
                    }
                }
            } catch {}
        }

        if (!canonicalUrl) {
            return { success: false, error: 'Could not upload profile picture to storage. Please check connectivity and try again.' };
        }

        const { data: rpcData, error: rpcError } = await nas.rpc('erp_update_user_avatar', {
            p_session_token: opToken,
            p_target_user_id: null,
            p_avatar_url: canonicalUrl,
            p_source_app: 'desktop',
            p_ip_address: null,
            p_user_agent: `LE-SOFT-Desktop/${app.getVersion()}`,
        });
        if (rpcError || !rpcData?.success) {
            return { success: false, error: formatRpcErrorMessage(rpcError || rpcData, 'Failed to save profile picture.') };
        }
        return rpcData;
    });

    ipcMain.handle('remove-my-avatar', async () => {
        requireSession();
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, error: 'Active server session required.' };

        const { data: rpcData, error: rpcError } = await nas.rpc('erp_update_user_avatar', {
            p_session_token: opToken,
            p_target_user_id: null,
            p_avatar_url: null,
            p_source_app: 'desktop',
            p_ip_address: null,
            p_user_agent: `LE-SOFT-Desktop/${app.getVersion()}`,
        });
        if (rpcError || !rpcData?.success) {
            return { success: false, error: formatRpcErrorMessage(rpcError || rpcData, 'Failed to remove profile picture.') };
        }
        return rpcData;
    });

    ipcMain.handle('record-user-activity', async (_e, payload: any) => {
        requireSession();
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, skipped: true };
        const { data, error } = await nas.rpc('erp_record_user_activity', {
            p_session_token: opToken,
            p_module: String(payload?.module || 'desktop'),
            p_action: String(payload?.action || 'EVENT'),
            p_entity_type: payload?.entityType || null,
            p_entity_id: payload?.entityId != null ? String(payload.entityId) : null,
            p_description: String(payload?.description || ''),
            p_source_app: 'desktop',
            p_outcome: payload?.outcome === 'failure' ? 'failure' : 'success',
            p_metadata: payload?.metadata && typeof payload.metadata === 'object' ? payload.metadata : {},
            p_request_id: payload?.requestId || null,
            p_ip_address: null,
            p_user_agent: `LE-SOFT-Desktop/${app.getVersion()}`,
            p_correlation_key: payload?.correlationKey || null,
        });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Failed to record activity.') };
        return data;
    });

    ipcMain.handle('get-my-activity-logs', async (_e, filters: any) => {
        requireSession();
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, error: 'Active server session required.', items: [], total: 0 };
        const { data, error } = await nas.rpc('erp_get_my_activity_logs', {
            p_session_token: opToken,
            p_search: filters?.search || null,
            p_module: filters?.module || null,
            p_action: filters?.action || null,
            p_outcome: filters?.outcome || null,
            p_date_from: filters?.dateFrom || null,
            p_date_to: filters?.dateTo || null,
            p_limit: Math.max(1, Math.min(100, Number(filters?.limit || 25))),
            p_offset: Math.max(0, Number(filters?.offset || 0)),
        });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Failed to load your activity logs.'), items: [], total: 0 };
        return data;
    });

    ipcMain.handle('get-admin-activity-logs', async (_e, filters: any) => {
        const session = requireSession();
        const perms = (session as any)?.permissions || {};
        const allowed = isSessionSuperadmin(session) || Boolean(perms?.view_audit_logs) || Boolean(perms?.manage_sessions);
        if (!allowed) {
            return { success: false, error: 'Unauthorized: Activity audit dashboard requires Super Admin or View Activity Audit Logs permission.', items: [], total: 0 };
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas || !opToken) return { success: false, error: 'Active server session required.', items: [], total: 0 };
        const { data, error } = await nas.rpc('erp_get_admin_activity_logs', {
            p_session_token: opToken,
            p_user_id: filters?.userId ? Number(filters.userId) : null,
            p_user_search: filters?.userSearch || null,
            p_module: filters?.module || null,
            p_action: filters?.action || null,
            p_outcome: filters?.outcome || null,
            p_source_app: filters?.sourceApp || null,
            p_entity_type: filters?.entityType || null,
            p_entity_id: filters?.entityId || null,
            p_search: filters?.search || null,
            p_date_from: filters?.dateFrom || null,
            p_date_to: filters?.dateTo || null,
            p_limit: Math.max(1, Math.min(500, Number(filters?.limit || 25))),
            p_offset: Math.max(0, Number(filters?.offset || 0)),
        });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Failed to load activity audit logs.'), items: [], total: 0 };
        return data;
    });

    // ═══ USERS ════════════════════════════════════════════════════════════════
    ipcMain.handle('get-users', async () => {
        requireSession();
        // Select strictly the columns granted SELECT to nas_authenticated on public.users.
        // avatar_url and avatar_updated_at (added in Migration 104) are NOT column-granted
        // on public.users; own-profile avatars are served via erp_get_my_profile RPC.
        const { data, error } = await supabase
            .from('users')
            .select('id,username,full_name,role,email,phone,is_active,created_at,group_id')
            .order('created_at', { ascending: false });
        if (error) {
            throw new Error(formatRpcErrorMessage(error, 'Failed to load users.'));
        }
        return decryptRows(data || []);
    });

    // Helper to asynchronously publish created/updated users to the WordPress website database
    const publishUserToWebsite = async (userPayload: {
        operation: 'create' | 'update' | 'delete' | 'sync-group';
        softwareUserId?: number;
        username: string;
        password?: string;
        fullName?: string;
        role?: string;
        email?: string;
        phone?: string;
        groupId?: number | null;
        groupName?: string;
        previousGroupName?: string;
    }): Promise<{ success: boolean; message?: string; skipped?: boolean; details?: any }> => {
        try {
            if (isNonProductionEnvironment()) {
                return {
                    success: true,
                    skipped: true,
                    message: 'Website user sync skipped in non-production environment to protect production portal.leadingedge.com.bd.',
                };
            }

            const opToken = SessionManager.getOperatorSessionToken();
            if (!opToken) {
                return { success: false, message: 'No active TrueNAS operator session token is available for secure website sync.' };
            }

            const postData = JSON.stringify(userPayload);
            return await new Promise((resolve) => {
                const req = https.request({
                    hostname: 'portal.leadingedge.com.bd',
                    port: 443,
                    path: userPayload.operation === 'sync-group'
                        ? '/wp-json/le-make/v1/sync-group-users'
                        : '/wp-json/le-make/v1/publish-user',
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(postData),
                        'X-LE-Operator-Token': opToken,
                        'Authorization': `Bearer ${opToken}`,
                        'User-Agent': 'LE-SOFT-Desktop'
                    },
                    timeout: 10000
                }, (res: any) => {
                    let body = '';
                    res.on('data', (c: any) => { body += c; });
                    res.on('end', () => {
                        let response: any = {};
                        try { response = JSON.parse(body || '{}'); } catch {}
                        const success = res.statusCode >= 200 && res.statusCode < 300 && response.success !== false;
                        if (!success) console.warn('[PUBLISH USER TO WEBSITE] Sync rejected; HTTP', res.statusCode);
                        resolve({
                            success,
                            skipped: response.skipped === true,
                            message: response.message || (success ? undefined : (response.error || 'Website user sync failed.')),
                            details: response.result || response.errors || undefined,
                        });
                    });
                });

                req.on('error', (e: any) => {
                    console.warn('[PUBLISH USER TO WEBSITE] Network sync failed:', e.message);
                    resolve({ success: false, message: 'Website user sync could not connect.' });
                });
                req.on('timeout', () => {
                    req.destroy(new Error('Website user sync timed out.'));
                });

                req.write(postData);
                req.end();
            });
        } catch (err: any) {
            console.warn('[PUBLISH USER TO WEBSITE] Sync error:', err?.message);
            return { success: false, message: 'Website user sync failed.' };
        }
    };

    ipcMain.handle('create-user', async (_e, user) => {
        const { username, password, fullName, role, groupId, email, phone } = user || {};
        const session = requireSession();
        const reqRole = (session.role || '').toLowerCase();
        const isAdminOrSuper = reqRole === 'superadmin' || reqRole === 'admin';
        const canCreate = isAdminOrSuper || !!session.permissions?.['can_create_user'];

        if (!canCreate) {
            return { success: false, error: 'Unauthorized: You do not have permission to create users.' };
        }

        if (role === 'superadmin' && reqRole !== 'superadmin') {
            return { success: false, error: 'Only Super Administrators can assign the Super Admin role.' };
        }
        if (!username?.trim()) return { success: false, error: 'Username is required' };
        if (!password || password.length < 4) return { success: false, error: 'Password must be at least 4 characters' };

        const cleanUsername = username.trim();
        const emailToUse = email?.trim() || (cleanUsername.includes('@') ? cleanUsername : `${cleanUsername}@lesoft.local`);
        const parsedGroupId = (groupId !== undefined && groupId !== null && groupId !== '') ? parseInt(groupId as any, 10) : null;

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            return { success: false, error: 'NAS primary PostgREST connection is required to create users (desktop service_role keys are prohibited).' };
        }
        if (!opToken) {
            return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };
        }

        const { data: rpcRes, error: rpcErr } = await nas.rpc('erp_create_user', {
            p_session_token: opToken,
            p_username: cleanUsername,
            p_password: String(password),
            p_full_name: fullName || cleanUsername,
            p_role: role || 'operator',
            p_group_id: Number.isInteger(parsedGroupId) ? parsedGroupId : null,
            p_email: emailToUse,
            p_phone: phone || '',
        });
        if (rpcErr) {
            return { success: false, error: formatRpcErrorMessage(rpcErr, 'Failed to create user.') };
        }

        const finalUserId = Number(rpcRes?.id);
        const websiteSync = await publishUserToWebsite({
            operation: 'create',
            softwareUserId: finalUserId,
            username: cleanUsername,
            password: password,
            fullName: fullName || cleanUsername,
            role: role || 'operator',
            email: emailToUse,
            phone: phone || '',
            groupId: Number.isInteger(parsedGroupId) ? parsedGroupId : null,
        });

        return {
            success: true,
            id: finalUserId,
            websiteSync,
            cloudAuthSync: {
                synced: false,
                pendingCutover: true,
                message: 'User created on TrueNAS primary DB via scoped RPC; Supabase Cloud Auth provisioning requires server-side Edge Function cutover.',
            },
        };
    });

    ipcMain.handle('update-user', async (_e, user) => {
        const { id, username, fullName, role, email, phone, isActive, password, groupId } = user || {};
        const session = requireSession();
        const reqRole = (session.role || '').toLowerCase();
        const isAdminOrSuper = reqRole === 'superadmin' || reqRole === 'admin';
        const targetUserId = Number(id);
        const isSelf = Number(session.userId) === targetUserId;
        const canEdit = isAdminOrSuper || isSelf || !!session.permissions?.['can_edit_user'];

        if (!Number.isInteger(targetUserId) || targetUserId < 1) {
            throw new Error('Invalid user ID.');
        }
        if (!canEdit) {
            throw new Error('Unauthorized: You do not have permission to update this user.');
        }

        if (isSelf && !isAdminOrSuper) {
            const elevatedFields = [username, role, email, phone, isActive, password, groupId];
            if (elevatedFields.some(value => value !== undefined)) {
                throw new Error('Unauthorized: Self-service profile edits are limited to the display name.');
            }
            if (typeof fullName !== 'string' || !fullName.trim() || fullName.trim().length > 120) {
                throw new Error('Display name must contain 1 to 120 characters.');
            }
        }

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error('NAS primary PostgREST connection is required to update users (desktop service_role keys are prohibited).');
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }

        const parsedGroupId = (groupId !== undefined && groupId !== null && groupId !== '') ? parseInt(groupId as any, 10) : null;
        const clearGroupId = groupId === null || groupId === '';
        const isActiveValue = isActive === undefined ? null : (Number(isActive) ? 1 : 0);

        const { data: rpcRes, error: rpcErr } = await nas.rpc('erp_update_user', {
            p_session_token: opToken,
            p_user_id: targetUserId,
            p_full_name: fullName !== undefined ? String(fullName).trim() : null,
            p_role: role ?? null,
            p_group_id: Number.isInteger(parsedGroupId) ? parsedGroupId : null,
            p_clear_group_id: clearGroupId,
            p_email: email !== undefined ? String(email) : null,
            p_phone: phone !== undefined ? String(phone) : null,
            p_is_active: isAdminOrSuper || !isSelf ? isActiveValue : null,
            p_new_password: (password && String(password).trim() !== '') ? String(password) : null,
        });
        if (rpcErr) {
            throw new Error(formatRpcErrorMessage(rpcErr, 'Failed to update user.'));
        }

        const updatedUser = rpcRes?.user || {};
        const websiteSync = await publishUserToWebsite({
            operation: 'update',
            softwareUserId: targetUserId,
            username: username || updatedUser?.username,
            password: (password && String(password).trim() !== '') ? password : undefined,
            fullName: fullName !== undefined ? String(fullName).trim() : updatedUser?.full_name,
            role: role || updatedUser?.role,
            email: email !== undefined ? email : updatedUser?.email,
            phone: phone !== undefined ? phone : updatedUser?.phone,
            groupId: groupId !== undefined ? parsedGroupId : updatedUser?.group_id,
        });

        return { success: true, websiteSync };
    });

    ipcMain.handle('delete-user', async (_e, id: number) => {
        const session = requireSession();
        const reqRole = (session.role || '').toLowerCase();
        const isAdminOrSuper = reqRole === 'superadmin' || reqRole === 'admin';
        if (!isAdminOrSuper) {
            throw new Error('Unauthorized: Only administrators can delete users.');
        }
        if (session.userId === id) {
            throw new Error('Cannot delete your own active user account.');
        }

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error('NAS primary PostgREST connection is required to delete users (desktop service_role keys are prohibited).');
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }

        const { data: rpcRes, error: rpcErr } = await nas.rpc('erp_delete_user', {
            p_session_token: opToken,
            p_target_user_id: Number(id),
        });
        if (rpcErr) {
            throw new Error(formatRpcErrorMessage(rpcErr, 'Failed to delete user.'));
        }

        const deletedUsername = rpcRes?.deleted_username;
        const websiteSync = deletedUsername
            ? await publishUserToWebsite({ operation: 'delete', softwareUserId: id, username: deletedUsername })
            : { success: false, message: 'The deleted account username was unavailable for website sync.' };

        return { success: true, websiteSync };
    });

    ipcMain.handle('authenticate-user', async (_e, credentials) => {
        const username = typeof credentials?.username === 'string' ? credentials.username.trim() : '';
        const password = typeof credentials?.password === 'string' ? credentials.password : '';
        if (!username || !password) return { success: false, error: 'Invalid credentials' };

        const bf = checkBruteForce(username);
        if (bf.locked) return { success: false, error: `Too many failed attempts. Try again in ${bf.remaining} minute(s).` };

        const finalizeAuthenticatedOperator = async (effectiveData: any) => {
            const row = effectiveData.user;
            if (row.is_active === false || Number(row.is_active) === 0) {
                return { success: false, errorCode: 'ACCOUNT_INACTIVE', error: 'Your account has been disabled.' };
            }
            if (row.user_groups?.is_active === false || row.user_groups?.is_active === 0 || row.user_groups?.is_active === '0') {
                return { success: false, errorCode: 'ACCOUNT_INACTIVE', error: 'Your user group has been disabled. Ask an administrator to reactivate it.' };
            }

            // Licensing is verified locally via Ed25519 (license-manager.ts);
            // migration 007 intentionally revokes direct table access to public.app_license from nas_authenticated.
            const licenseWarning: string | null = null;

            SessionManager.setOperatorSessionToken(effectiveData.session_token);
            SessionManager.setOperatorSessionExpiresAt(
                typeof effectiveData.expires_at === 'string' ? effectiveData.expires_at : null
            );
            SupabaseQuotaManager.getInstance().registerReconciliationClient(null);

            const { password_hash: _omit, user_groups, ...safeUser } = row;
            safeUser.permissions = user_groups?.is_active === false ? {} : (user_groups?.permissions ?? {});

            // Compute local bcrypt verifier only after server verification succeeded so offline vault unlock works without touching PostgreSQL hashes.
            const offlineVerifierHash = await bcrypt.hash(password, 10);
            resetLoginAttempts(username);
            await saveSession({
                id: row.id,
                username: row.username,
                email: row.email ?? null,
                full_name: row.full_name,
                role: row.role,
                password_hash: offlineVerifierHash,
                permissions: safeUser.permissions,
                group_id: row.group_id ?? null,
                expires_at: typeof effectiveData.expires_at === 'string' ? effectiveData.expires_at : null,
            });
            SessionManager.setSession(safeUser);
            void registerDevice(safeUser.username || username);
            return { success: true, user: safeUser, licenseWarning, offlineMode: false };
        };

        const runAutomaticWorkstationEnrollment = async (): Promise<any | null> => {
            try {
                const enrollMod = await import('./services/auth/WorkstationEnrollmentService');
                // 1. If the workstation already holds a stored enrollment refresh token, try silent refresh first
                const refreshRes = await enrollMod.trySilentRefreshWorkstationJwt();
                if (refreshRes.refreshed) {
                    return { refreshedOnly: true };
                }
                if (refreshRes.revoked) {
                    return {
                        success: false,
                        errorCode: 'WORKSTATION_REVOKED',
                        error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
                    };
                }

                // 2. Otherwise transparently enroll this licensed workstation during normal operator login
                const enrollRes = await enrollMod.enrollWorkstationOnLogin({ username, password });
                if (!enrollRes.attempted) {
                    return null;
                }
                if (enrollRes.authenticated && enrollRes.sessionToken && enrollRes.user) {
                    return await finalizeAuthenticatedOperator({
                        authenticated: true,
                        session_token: enrollRes.sessionToken,
                        expires_at: enrollRes.expiresAt,
                        user: enrollRes.user,
                    });
                }
                if (enrollRes.errorCode === 'AUTH_RATE_LIMITED') {
                    return { success: false, errorCode: 'AUTH_RATE_LIMITED', error: enrollRes.error || 'Too many failed login attempts. Try again shortly.' };
                }
                if (enrollRes.errorCode === 'INVALID_CREDENTIALS' || enrollRes.errorCode === 'ACCOUNT_INACTIVE') {
                    recordFailedLogin(username);
                    return { success: false, errorCode: enrollRes.errorCode, error: enrollRes.error || 'Invalid username or password.' };
                }
                if (enrollRes.errorCode === 'WORKSTATION_REVOKED' || enrollRes.errorCode === 'INVALID_LICENSE') {
                    return { success: false, errorCode: enrollRes.errorCode, error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE };
                }
                if (enrollRes.errorCode === 'SERVER_ENROLLMENT_NOT_DEPLOYED') {
                    return { success: false, errorCode: 'SERVER_ENROLLMENT_NOT_DEPLOYED', error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE };
                }
                return null; // Unreachable -> allow encrypted offline vault fallback
            } catch {
                return null;
            }
        };

        // --- STEP 0: If workstation lacks a valid NAS JWT on a clean/expired install, auto-enroll transparently ---
        const envMode = getRuntimeEnvironment();
        const canAttemptAutoEnroll = envMode !== 'development' || Boolean(process.env.LE_WORKSTATION_ENROLLMENT_URL);
        let preAuthJwtStatus: string = 'valid';
        try {
            const sbMod = await import('./supabase');
            if (typeof sbMod.getNasJwtDiagnostics === 'function') {
                preAuthJwtStatus = sbMod.getNasJwtDiagnostics().status;
            }
        } catch {}

        if (canAttemptAutoEnroll && preAuthJwtStatus !== 'valid') {
            const autoResult = await runAutomaticWorkstationEnrollment();
            if (autoResult && !autoResult.refreshedOnly) {
                return autoResult;
            }
        }

        // --- PRIMARY & SOLE ONLINE AUTHENTICATOR: TrueNAS PostgreSQL erp_authenticate_operator RPC ---
        let activeNasClient = nasClient;
        try {
            const sbMod = await import('./supabase');
            if (typeof sbMod.ensureNasReadyForAuth === 'function') {
                const resolvedNas = await sbMod.ensureNasReadyForAuth(2500);
                if (resolvedNas) activeNasClient = resolvedNas;
            } else if (typeof sbMod.getDbClients === 'function') {
                const resolvedNas = sbMod.getDbClients()?.nas;
                if (resolvedNas) activeNasClient = resolvedNas;
            }
        } catch {}

        if (activeNasClient) {
            try {
                const { data: opSessionData, error: opSessionErr } = await activeNasClient.rpc('erp_authenticate_operator', {
                    p_login: username,
                    p_password: password,
                    p_device_id: DEVICE_ID,
                    p_device_type: 'PC',
                });

                const parseRpcBody = (err: any): any => {
                    if (!err) return null;
                    if (typeof err === 'object' && ('error_code' in err || 'authenticated' in err || 'code' in err)) return err;
                    try { return JSON.parse(String(err.message || err.details || '{}')); } catch { return null; }
                };

                const errPayload = parseRpcBody(opSessionErr);
                const effectiveData = (opSessionData && typeof opSessionData === 'object') ? opSessionData : errPayload;

                if (!opSessionErr && effectiveData?.authenticated === true && effectiveData?.session_token && effectiveData?.user) {
                    return await finalizeAuthenticatedOperator(effectiveData);
                }

                // Explicit credential or lockout denial from PostgreSQL RPC
                const rpcCode = String(effectiveData?.error_code || '');
                if (rpcCode === 'AUTH_RATE_LIMITED') {
                    return { success: false, errorCode: 'AUTH_RATE_LIMITED', error: effectiveData?.message || 'Too many failed login attempts. Try again in 15 minutes.' };
                }
                if (rpcCode === 'INVALID_CREDENTIALS' || rpcCode === 'ACCOUNT_INACTIVE') {
                    recordFailedLogin(username);
                    return { success: false, errorCode: rpcCode, error: effectiveData?.message || 'Invalid username or password.' };
                }

                const rpcErrMsg = String(opSessionErr?.message || effectiveData?.message || '');
                const rpcErrCode = String(opSessionErr?.code || effectiveData?.code || '');

                // Explicit Cloudflare Access denial — do not mask as network unreachable
                if (rpcErrCode === 'CF_ACCESS_DENIED' || /Cloudflare Access denied|Cloudflare Access or proxy blocked/i.test(rpcErrMsg)) {
                    console.warn('[AUTH] Gateway access denial during authentication');
                    return {
                        success: false,
                        errorCode: 'CF_ACCESS_DENIED',
                        error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
                    };
                }

                // If PostgREST rejected the workstation JWT (PGRST301 / 401), try one automatic re-enrollment before failing closed
                if (rpcErrCode === 'PGRST301' || /PGRST301|NAS database credential|PostgREST authentication error/i.test(rpcErrMsg)) {
                    if (canAttemptAutoEnroll && preAuthJwtStatus === 'valid') {
                        const recoveryResult = await runAutomaticWorkstationEnrollment();
                        if (recoveryResult && !recoveryResult.refreshedOnly) {
                            return recoveryResult;
                        }
                        if (recoveryResult?.refreshedOnly) {
                            const refreshedNas = (await import('./supabase')).getDbClients?.()?.nas || activeNasClient;
                            const retryRes = await refreshedNas.rpc('erp_authenticate_operator', {
                                p_login: username,
                                p_password: password,
                                p_device_id: DEVICE_ID,
                                p_device_type: 'PC',
                            });
                            if (!retryRes.error && retryRes.data?.authenticated === true && retryRes.data?.session_token && retryRes.data?.user) {
                                return await finalizeAuthenticatedOperator(retryRes.data);
                            }
                        }
                    }
                    return {
                        success: false,
                        errorCode: 'NAS_JWT_INVALID',
                        error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
                    };
                }
                // Transient/offline network error falls through to encrypted offline vault
                console.warn('[AUTH] TrueNAS authentication unavailable, checking encrypted offline vault:', rpcErrMsg || rpcCode);
            } catch (reqErr: any) {
                const caughtMsg = String(reqErr?.message || reqErr || '');
                if (/Cloudflare Access denied|Cloudflare Access or proxy blocked/i.test(caughtMsg)) {
                    console.warn('[AUTH] Gateway access exception during authentication');
                    return {
                        success: false,
                        errorCode: 'CF_ACCESS_DENIED',
                        error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE,
                    };
                }
                console.warn('[AUTH] TrueNAS authentication request error, checking encrypted offline vault:', caughtMsg);
            }
        }

        // --- FALLBACK: Offline/NAS Unreachable → encrypted session vault ---
        const vaultRes = await loadSession({ username, password });
        if (vaultRes) {
            resetLoginAttempts(username);
            SessionManager.setOperatorSessionToken(null);
            SessionManager.setOperatorSessionExpiresAt(null);
            SessionManager.setSession(vaultRes.user);
            return { success: true, user: vaultRes.user, offlineMode: true };
        }

        if (!activeNasClient) {
            return { success: false, errorCode: 'NAS_NOT_CONFIGURED', error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE };
        }

        recordFailedLogin(username);
        return { success: false, errorCode: 'NAS_UNREACHABLE', error: FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE };
    });

    ipcMain.handle('validate-operator-session', async () => {
        const session = SessionManager.getSession();
        if (!session) {
            return { valid: false, reason: 'NO_SESSION' };
        }
        if (SessionManager.isOperatorSessionExpired()) {
            clearSession();
            SessionManager.clearSession();
            if (typeof (cache as any).clearAll === 'function') (cache as any).clearAll();
            return { valid: false, reason: 'EXPIRED' };
        }
        const opToken = SessionManager.getOperatorSessionToken();
        const nas = getScopedAdminNasClient();
        if (opToken && nas) {
            try {
                const { data, error } = await nas.rpc('erp_validate_operator_session', {
                    p_session_token: opToken,
                });
                if (!error && data && typeof data === 'object' && data.valid === false) {
                    clearSession();
                    SessionManager.clearSession();
                    if (typeof (cache as any).clearAll === 'function') (cache as any).clearAll();
                    return { valid: false, reason: 'REVOKED_OR_EXPIRED' };
                }
            } catch {
                // Transient network outage does not revoke an otherwise unexpired local session.
            }
        }
        return {
            valid: true,
            user: session,
            expiresAt: SessionManager.getOperatorSessionExpiresAt(),
        };
    });

    ipcMain.handle('clear-session', async () => {
        try {
            const opToken = SessionManager.getOperatorSessionToken();
            const nas = getScopedAdminNasClient();
            if (opToken && nas) {
                try {
                    await nas.rpc('erp_revoke_operator_session', { p_session_token: opToken });
                } catch {}
            }
            SupabaseQuotaManager.getInstance().registerReconciliationClient(null);
            clearSession();
            SessionManager.clearSession();
            if (typeof (cache as any).clearAll === 'function') (cache as any).clearAll();
            return { success: true };
        } catch (e) {
            return { success: false, error: String(e) };
        }
    });

    // ═══ ACTIVE SESSION KICKING ═══════════════════════════════════════════════
    ipcMain.handle('get-active-sessions', async () => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            return { success: false, error: 'Unauthorized: Administrator access required.' };
        }
        // Migration 007 grants column-level SELECT on public.users excluding operational presence columns.
        // Derive active sessions from device_sessions (permitted to nas_authenticated) joined with safe users columns.
        const cutoffIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        const [devicesRes, usersRes] = await Promise.all([
            supabase.from('device_sessions')
                .select('device_id,username,platform,last_seen')
                .gte('last_seen', cutoffIso)
                .order('last_seen', { ascending: false }),
            supabase.from('users')
                .select('id,username,full_name,role,email,phone,is_active'),
        ]);
        if (devicesRes.error) return { success: false, error: devicesRes.error.message };
        if (usersRes.error) return { success: false, error: usersRes.error.message };

        const userByUsername = new Map<string, any>();
        for (const u of (usersRes.data || [])) {
            if (u?.username) userByUsername.set(String(u.username).toLowerCase(), u);
        }
        const seenUserIds = new Set<number>();
        const activeSessions: any[] = [];
        for (const d of (devicesRes.data || [])) {
            const uname = String(d?.username || '').toLowerCase();
            if (!uname) continue;
            const userRow = userByUsername.get(uname);
            if (!userRow || seenUserIds.has(userRow.id)) continue;
            seenUserIds.add(userRow.id);
            const platform = String(d?.platform || '');
            activeSessions.push({
                id: userRow.id,
                username: userRow.username,
                full_name: userRow.full_name,
                role: userRow.role,
                email: userRow.email,
                phone: userRow.phone,
                is_active: userRow.is_active,
                device_type: /android|ios|iphone/i.test(platform) ? 'Phone' : 'PC',
                last_active_at: d.last_seen,
            });
        }
        return { success: true, data: activeSessions };
    });

    ipcMain.handle('verify-admin-password', async (_e, { password }) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            return { success: false, error: 'Unauthorized: Administrator access required.' };
        }
        if (!password) return { success: false, error: 'Missing password' };

        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            return { success: false, error: 'NAS primary PostgREST connection is required to verify admin password.' };
        }
        if (!opToken) {
            return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };
        }

        const { data: verified, error } = await nas.rpc('erp_verify_admin_password', {
            p_session_token: opToken,
            p_password: String(password),
        });
        if (error) {
            return { success: false, error: formatRpcErrorMessage(error, 'Failed to verify admin password') };
        }
        return verified === true ? { success: true } : { success: false, error: 'Incorrect password' };
    });

    ipcMain.handle('kick-user-session', async (_e, userId: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            return { success: false, error: 'Unauthorized: Administrator access required.' };
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            return { success: false, error: 'NAS primary PostgREST connection is required for session revocation.' };
        }
        if (!opToken) {
            return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };
        }
        const { error } = await nas.rpc('erp_kick_user_session', {
            p_session_token: opToken,
            p_target_user_id: Number(userId),
        });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Failed to revoke user session.') };
        return { success: true };
    });

    // ═══ SETTINGS ═════════════════════════════════════════════════════════════
    ipcMain.handle('get-settings', async () => {
        requireSession();
        const { data } = await supabase.from('companies').select('*').eq('id', 1).maybeSingle();
        return data || {};
    });

    ipcMain.handle('get-device-sessions', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) return { success: false, error: 'Unauthorized: Superadmin access required.' };
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) return { success: false, error: 'NAS primary PostgREST connection is required for device session audit.' };
        if (!opToken) return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };

        const { data, error } = await nas.rpc('erp_get_device_sessions', { p_session_token: opToken });
        if (error) return { success: false, error: formatRpcErrorMessage(error, 'Failed to query device sessions.') };
        return { success: true, data: Array.isArray(data) ? data : [] };
    });

    ipcMain.handle('force-update-all', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) return { success: false, error: 'Unauthorized: Superadmin access required.' };

        const { error } = await supabase.from('system_broadcasts').insert({
            event: 'force-update',
            payload: { timestamp: Date.now() },
            created_by: session.username || session.fullName || 'superadmin',
        });
        if (error) return { success: false, error: error.message };
        return { success: true };
    });

    ipcMain.handle('clear-database', async (_e, { section, password }) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            return { success: false, error: 'Unauthorized: Only superadmin can perform this action.' };
        }
        if (!section || !password) {
            return { success: false, error: 'Missing required fields: section or password.' };
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) return { success: false, error: 'NAS primary PostgREST connection is required for database maintenance.' };
        if (!opToken) return { success: false, error: 'Unauthorized: Server-verified operator session token required.' };

        const { data, error } = await nas.rpc('erp_clear_database_section', {
            p_session_token: opToken,
            p_section: String(section),
            p_password: String(password),
        });
        if (error || (data && (data as any).success === false)) {
            const errObj = error || { message: (data as any)?.message || (data as any)?.error_code };
            return { success: false, error: formatRpcErrorMessage(errObj, 'Database section clear failed.') };
        }
        return { success: true, ...(typeof data === 'object' && data ? data : {}) };
    });

    ipcMain.handle('update-settings', async (_e, s) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const { error } = await supabase.from('companies').update({
            name: s.name,
            mailing_name: s.mailingName || '',
            address: s.address || '',
            country: s.country || 'Bangladesh',
            state: s.state || '',
            phone: s.phone || '',
            email: s.email || '',
            financial_year_from: s.financialYearFrom || '',
            books_begin_from: s.booksBeginFrom || '',
            base_currency_symbol: s.currencySymbol || '৳',
            max_exchanges_per_bill: s.maxExchangesPerBill || 1
        }).eq('id', 1);
        if (error) throw error;
        return { success: true };
    });

    // ═══ POLICY ════════════════════════════════════════════════════════════════
    ipcMain.handle('get-policy', async () => {
        requireSession();
        const { data } = await supabase.from('companies').select('max_price_adjustment').eq('id', 1).maybeSingle();
        return { maxPriceAdjustment: Number(data?.max_price_adjustment ?? 0) };
    });

    ipcMain.handle('save-policy', async (_e, policy: { maxPriceAdjustment: number }) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const { error } = await supabase.from('companies')
            .update({ max_price_adjustment: Number(policy.maxPriceAdjustment ?? 0) })
            .eq('id', 1);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('get-db-connection-state', async () => {
        requireSuperadmin();
        const { failoverEngine } = await import('./supabase');
        const status = failoverEngine.getStatus();
        return {
            connectionState: status.connectionTier,
            activeNasUrl: status.activeNasUrl,
            isNasOnline: status.isNasReachable,
            nasAuthorizationError: status.nasAuthorizationError,
            activeTarget: status.activeTarget,
            circuitState: status.circuitState,
            supabaseAdminConfigured: status.supabaseAdminConfigured,
            pendingReconciliationCount: status.pendingReconciliationCount,
            metrics: status.metrics
        };
    });

    ipcMain.handle('get-db-status', async () => {
        requireSuperadmin();
        const { failoverEngine } = await import('./supabase');
        return failoverEngine.getStatus();
    });

    ipcMain.handle('trigger-db-reconcile', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Database reconciliation requires Superadmin privileges.');
        }
        const { failoverEngine } = await import('./supabase');
        return await failoverEngine.reconcileFallbackWrites();
    });

    ipcMain.handle('trigger-retention-cleanup', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Retention cleanup requires Superadmin privileges.');
        }
        const { failoverEngine } = await import('./supabase');
        return await failoverEngine.maintainSupabaseRetention();
    });

    ipcMain.handle('trigger-db-bootstrap', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Database bootstrap requires Superadmin privileges.');
        }
        const { failoverEngine } = await import('./supabase');
        return await failoverEngine.bootstrapFallbackDataset();
    });

    const isApprovedPrivateDirectNasUrl = (rawUrl: string): boolean => {
        try {
            const parsed = new URL(rawUrl.trim());
            if (!['http:', 'https:'].includes(parsed.protocol)) return false;
            if (parsed.username || parsed.password) return false;
            const host = parsed.hostname.toLowerCase();
            if (['localhost', '127.0.0.1', '::1'].includes(host)) return true;
            if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
            if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
            if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
            if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
            return false;
        } catch {
            return false;
        }
    };

    const buildPreloginConnectionStatus = async (probeEnrollment = true) => {
        const environment = getRuntimeEnvironment();
        const sbMod = await import('./supabase');
        const cfg = typeof sbMod.loadConfig === 'function' ? sbMod.loadConfig() : ({} as any);
        const jwtDiag = typeof sbMod.getNasJwtDiagnostics === 'function'
            ? sbMod.getNasJwtDiagnostics()
            : { status: 'missing', role: null, expiresAtIso: null, detail: 'NAS database JWT is not configured.' };
        const failoverStatus = sbMod.failoverEngine?.getStatus?.() || {
            activeNasUrl: null,
            connectionTier: 'offline',
            isNasReachable: false,
            nasAuthorizationError: false,
        };
        const hasCfAccess = Boolean(cfg?.cfAccessClientId && cfg?.cfAccessClientSecret);
        const session = SessionManager.getSession();
        const isSuper = isSessionSuperadmin(session);
        let enrollmentStatus = {
            enrollmentServiceReachable: false,
            enrollmentEnabled: false,
            enrollmentEndpoint: null as string | null,
            hasStoredEnrollment: false,
            jwtNeedsRefresh: jwtDiag.status !== 'valid',
        };
        if (probeEnrollment && (environment !== 'development' || Boolean(process.env.LE_WORKSTATION_ENROLLMENT_URL))) {
            try {
                const enrollMod = await import('./services/auth/WorkstationEnrollmentService');
                if (typeof enrollMod.probeWorkstationEnrollmentStatus === 'function') {
                    enrollmentStatus = await enrollMod.probeWorkstationEnrollmentStatus();
                }
            } catch {}
        }

        const needsWorkstationBootstrap =
            environment !== 'development' &&
            (jwtDiag.status !== 'valid' ||
                Boolean(failoverStatus.nasAuthorizationError) ||
                (!failoverStatus.isNasReachable && !hasCfAccess));
        const autoProvisioningReady = jwtDiag.status === 'valid' || enrollmentStatus.enrollmentEnabled;

        return {
            environment,
            activeNasUrl: failoverStatus.activeNasUrl || cfg?.nasTunnelUrl || cfg?.nasUrl || null,
            connectionTier: failoverStatus.connectionTier,
            isNasReachable: Boolean(failoverStatus.isNasReachable),
            nasAuthorizationError: Boolean(failoverStatus.nasAuthorizationError),
            nasJwtStatus: jwtDiag.status,
            nasJwtDetail: jwtDiag.detail,
            hasValidNasJwt: jwtDiag.status === 'valid',
            hasCfAccess,
            cfAccessClientIdConfigured: Boolean(cfg?.cfAccessClientId),
            nasTunnelUrl: cfg?.nasTunnelUrl || (environment === 'production' ? 'https://db.lenas.me' : ''),
            nasUrl: cfg?.nasUrl || '',
            enrollmentServiceReachable: enrollmentStatus.enrollmentServiceReachable,
            enrollmentEnabled: enrollmentStatus.enrollmentEnabled,
            hasStoredEnrollment: enrollmentStatus.hasStoredEnrollment,
            autoProvisioningReady,
            canBootstrapConnection: isSuper || (!session && needsWorkstationBootstrap),
        };
    };

    ipcMain.handle('get-prelogin-connection-status', async () => {
        try {
            const session = SessionManager.getSession();
            if (!isSessionSuperadmin(session)) {
                const full = await buildPreloginConnectionStatus(false);
                return {
                    serviceReady: Boolean(full.autoProvisioningReady && full.hasValidNasJwt && !full.nasAuthorizationError),
                };
            }
            return await buildPreloginConnectionStatus();
        } catch (e: any) {
            if (!isSessionSuperadmin(SessionManager.getSession())) {
                return { serviceReady: false };
            }
            return {
                environment: getRuntimeEnvironment(),
                activeNasUrl: null,
                connectionTier: 'offline',
                isNasReachable: false,
                nasAuthorizationError: false,
                nasJwtStatus: 'missing',
                nasJwtDetail: e?.message || 'Unable to inspect connection state.',
                hasValidNasJwt: false,
                hasCfAccess: false,
                cfAccessClientIdConfigured: false,
                nasTunnelUrl: '',
                nasUrl: '',
                canBootstrapConnection: getRuntimeEnvironment() !== 'development',
            };
        }
    });

    ipcMain.handle('save-initial-workstation-config', async (_e, incoming: any) => {
        const current = await buildPreloginConnectionStatus(false);
        const session = SessionManager.getSession();
        if (!isSessionSuperadmin(session) && !current.canBootstrapConnection) {
            return {
                success: false,
                error: 'Unauthorized: Workstation TrueNAS credentials are already configured. Sign in as a Superadmin to modify them in Settings > Database & API.',
            };
        }

        const payload = incoming && typeof incoming === 'object' ? incoming : {};
        if (payload.serviceRoleKey !== undefined) {
            return { success: false, error: 'Supabase service_role keys are prohibited in desktop configuration.' };
        }
        if (payload.url !== undefined || payload.anonKey !== undefined) {
            return { success: false, error: 'Legacy Supabase project fields are prohibited in workstation connection setup.' };
        }

        const sanitized: Record<string, any> = {};

        if (typeof payload.nasTunnelUrl === 'string' && payload.nasTunnelUrl.trim()) {
            const tunnelDb = payload.nasTunnelUrl.trim().replace(/\/+$/, '');
            if (!isApprovedCloudflareDbTunnelUrl(tunnelDb)) {
                return { success: false, error: 'Tunnel Database URL must be an approved TrueNAS Cloudflare Tunnel endpoint (https://db.lenas.me).' };
            }
            sanitized.nasTunnelUrl = tunnelDb;
        }

        if (typeof payload.nasTunnelStorageUrl === 'string' && payload.nasTunnelStorageUrl.trim()) {
            const tunnelStorage = payload.nasTunnelStorageUrl.trim().replace(/\/+$/, '');
            if (!isApprovedCloudflareTunnelUrl(tunnelStorage, 'storage')) {
                return { success: false, error: 'Tunnel Storage URL must be an approved TrueNAS Cloudflare Storage endpoint (https://storage.lenas.me).' };
            }
            sanitized.nasTunnelStorageUrl = tunnelStorage;
        }

        if (typeof payload.nasUrl === 'string' && payload.nasUrl.trim()) {
            const directUrl = payload.nasUrl.trim().replace(/\/+$/, '');
            if (!isApprovedPrivateDirectNasUrl(directUrl)) {
                return { success: false, error: 'Direct TrueNAS URL must use a private LAN, Tailscale, or loopback address.' };
            }
            sanitized.nasUrl = directUrl;
        }

        if (typeof payload.nasLocalUrl === 'string' && payload.nasLocalUrl.trim()) {
            const localUrl = payload.nasLocalUrl.trim().replace(/\/+$/, '');
            if (!isApprovedPrivateDirectNasUrl(localUrl)) {
                return { success: false, error: 'Local LAN TrueNAS URL must use a private LAN or loopback address.' };
            }
            sanitized.nasLocalUrl = localUrl;
        }

        if (typeof payload.cfAccessClientId === 'string' && payload.cfAccessClientId.trim()) {
            sanitized.cfAccessClientId = payload.cfAccessClientId.trim();
        }
        if (typeof payload.cfAccessClientSecret === 'string' && payload.cfAccessClientSecret.trim()) {
            sanitized.cfAccessClientSecret = payload.cfAccessClientSecret.trim();
        }
        if (typeof payload.nasJwtToken === 'string' && payload.nasJwtToken.trim()) {
            const token = payload.nasJwtToken.trim();
            if (token.length > 16384 || token.split('.').length !== 3) {
                return { success: false, error: 'NAS database credential must be a valid 3-part HS256 JWT.' };
            }
            const sbMod = await import('./supabase');
            if (typeof sbMod.validateNasJwtClaims === 'function') {
                const diag = sbMod.validateNasJwtClaims(token);
                if (diag.status !== 'valid') {
                    return { success: false, error: `Invalid NAS JWT: ${diag.detail}` };
                }
            }
            sanitized.nasJwtToken = token;
        }

        if (Object.keys(sanitized).length === 0) {
            return { success: false, error: 'Enter at least one TrueNAS connection credential to save.' };
        }

        try {
            saveSupabaseConfig(sanitized);
            const sbMod = await import('./supabase');
            if (typeof sbMod.ensureNasReadyForAuth === 'function') {
                await sbMod.ensureNasReadyForAuth(3000);
            }
            const refreshed = await buildPreloginConnectionStatus(false);
            return {
                success: true,
                status: isSessionSuperadmin(session)
                    ? refreshed
                    : { serviceReady: Boolean(refreshed.autoProvisioningReady && refreshed.hasValidNasJwt && !refreshed.nasAuthorizationError) },
            };
        } catch (e: any) {
            return { success: false, error: e?.message || 'Failed to save workstation connection settings.' };
        }
    });

    ipcMain.handle('get-supabase-config', async () => {
        requireSuperadmin();
        try {
            const cfg = loadConfig();
            // NEVER return privileged secrets to the renderer; desktop never holds service_role
            return {
                url: cfg.url,
                anonKey: cfg.anonKey,
                nasUrl: cfg.nasUrl,
                nasLocalUrl: cfg.nasLocalUrl,
                nasStorageUrl: cfg.nasStorageUrl,
                nasLocalStorageUrl: cfg.nasLocalStorageUrl,
                nasAnonKey: cfg.nasAnonKey,
                nasTunnelUrl: cfg.nasTunnelUrl,
                nasTunnelStorageUrl: cfg.nasTunnelStorageUrl,
                cfAccessClientId: cfg.cfAccessClientId || '',
                // Mask privileged secrets so the UI can show •••••••• without receiving raw key material
                cfAccessClientSecret: cfg.cfAccessClientSecret ? '••••••••••••••••••••••••••••••••' : '',
                hasFieldEncryptionKey: !!(cfg.fieldEncryptionKey || process.env.LE_FIELD_ENCRYPTION_KEY),
                fieldEncryptionKey: cfg.fieldEncryptionKey ? '••••••••••••••••••••••••••••••••' : '',
                hasNasJwtToken: !!cfg.nasJwtToken,
                nasJwtDiagnostics: getNasJwtDiagnostics(),
            };
        } catch (e) {
            return { 
                url: '', 
                anonKey: '' 
            };
        }
    });

    ipcMain.handle('save-supabase-config', async (_e, newConfig) => {
        const session = SessionManager.getSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Superadmin access required.');
        }
        const configToSave = { ...(newConfig || {}) };
        try {
            if (configToSave.serviceRoleKey !== undefined) {
                throw new Error('Supabase service_role keys are prohibited in desktop configuration.');
            }
            if (configToSave.cfAccessClientSecret === '••••••••••••••••••••••••••••••••') {
                delete configToSave.cfAccessClientSecret;
            }
            if (configToSave.fieldEncryptionKey === '••••••••••••••••••••••••••••••••') {
                delete configToSave.fieldEncryptionKey;
            }
            if (configToSave.nasJwtToken !== undefined) {
                if (typeof configToSave.nasJwtToken !== 'string' || configToSave.nasJwtToken.length > 16384) {
                    throw new Error('NAS database credential must be a valid JWT string.');
                }
                const token = configToSave.nasJwtToken.trim();
                if (token && token.split('.').length !== 3) {
                    throw new Error('NAS database credential must be a valid JWT string.');
                }
                configToSave.nasJwtToken = token;
            }
            saveSupabaseConfig(configToSave);
            return { success: true };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    // ═══ USER GROUPS ══════════════════════════════════════════════════════════
    const portalSyncPermissionKey = '_le_portal_sync_enabled';
    const asPermissionObject = (value: any): Record<string, any> => {
        if (typeof value === 'string') {
            try { value = JSON.parse(value || '{}'); } catch { value = {}; }
        }
        return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : {};
    };
    const isEnabledFlag = (value: any, fallback: boolean): boolean => {
        if (value === undefined || value === null) return fallback;
        return ![false, 0, '0', 'false', 'no', 'off', ''].includes(
            typeof value === 'string' ? value.trim().toLowerCase() : value,
        );
    };

    ipcMain.handle('get-user-groups', async () => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['manage_users'] && !session.permissions?.['manage_groups']) {
            throw new Error('Unauthorized: Admin or User Group management permission required');
        }
        const { data, error } = await supabase.from('user_groups').select('*').order('id');
        if (error) {
            throw new Error(formatRpcErrorMessage(error, 'Failed to load user groups.'));
        }

        // Determine if requesting user is superadmin
        const isSuperAdmin = isSessionSuperadmin();

        const groups = (data || []).map((group: any) => {
            const normalized = decryptObject(group);
            const permissions = typeof normalized.permissions === 'string'
                ? (() => { try { return JSON.parse(normalized.permissions); } catch { return {}; } })()
                : { ...(normalized.permissions || {}) };
            normalized.permissions = {
                ...permissions,
                read_quotation: permissions.read_quotation !== undefined ? !!permissions.read_quotation : true,
                write_quotation: permissions.write_quotation !== undefined ? !!permissions.write_quotation : true,
            };
            return normalized;
        });

        // Filter out the Super Admin group from non-superadmin users
        const filtered = groups.filter(g => isSuperAdmin || g.name !== 'Super Admin');
        return filtered;
    });

    ipcMain.handle('create-user-group', async (_e, group) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required to manage user groups.');
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error('NAS primary PostgREST connection is required to create user groups (desktop service_role keys are prohibited).');
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }
        const groupPermissions = asPermissionObject(group?.permissions);
        groupPermissions[portalSyncPermissionKey] = isEnabledFlag(
            group?.portalSyncEnabled ?? group?.portal_sync_enabled ?? groupPermissions[portalSyncPermissionKey],
            false,
        );
        if (groupPermissions.read_quotation === undefined) groupPermissions.read_quotation = true;
        if (groupPermissions.write_quotation === undefined) groupPermissions.write_quotation = true;

        const { data, error } = await nas.rpc('erp_create_user_group', {
            p_session_token: opToken,
            p_name: String(group?.name || '').trim(),
            p_description: group?.description || '',
            p_permissions: groupPermissions,
        });
        if (error) throw new Error(formatRpcErrorMessage(error, 'Failed to create user group.'));
        const createdId = Number(data?.id);

        const cloudSync: { success: boolean; message?: string; pendingCutover?: boolean } = {
            success: false,
            pendingCutover: true,
            message: 'Primary records updated.',
        };

        const websiteSync = groupPermissions[portalSyncPermissionKey]
            ? await publishUserToWebsite({
                operation: 'sync-group',
                username: '',
                groupId: createdId,
                groupName: String(group?.name || ''),
            })
            : { success: true, skipped: true, message: 'Portal sync is disabled for this group.' };

        return { success: true, id: createdId, cloudSync, websiteSync };
    });

    ipcMain.handle('update-user-group', async (_e, group) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required to manage user groups.');
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error(FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE);
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }

        const { data: existingGroup, error: existingGroupError } = await supabase
            .from('user_groups')
            .select('name, permissions')
            .eq('id', group.id)
            .maybeSingle();
        if (existingGroupError) throw existingGroupError;

        const groupPermissions = asPermissionObject(group?.permissions);
        const currentPermissions = asPermissionObject(existingGroup?.permissions);
        const requestedPortalSync = group?.portalSyncEnabled ?? group?.portal_sync_enabled ?? groupPermissions[portalSyncPermissionKey];
        groupPermissions[portalSyncPermissionKey] = isEnabledFlag(
            requestedPortalSync,
            isEnabledFlag(currentPermissions[portalSyncPermissionKey], true),
        );
        if (groupPermissions.read_quotation === undefined) groupPermissions.read_quotation = true;
        if (groupPermissions.write_quotation === undefined) groupPermissions.write_quotation = true;

        const { error } = await nas.rpc('erp_update_user_group', {
            p_session_token: opToken,
            p_group_id: Number(group.id),
            p_name: String(group?.name || '').trim() || null,
            p_description: group?.description ?? null,
            p_permissions: groupPermissions,
            p_is_active: group?.is_active ?? true,
        });
        if (error) throw new Error(formatRpcErrorMessage(error, 'Failed to update user group.'));

        const cloudSync: { success: boolean; message?: string; pendingCutover?: boolean } = {
            success: false,
            pendingCutover: true,
            message: 'Primary records updated.',
        };

        const websiteSync = await publishUserToWebsite({
            operation: 'sync-group',
            username: '',
            groupId: Number(group.id),
            groupName: String(group?.name || ''),
            previousGroupName: String(existingGroup?.name || ''),
        });
        return { success: true, websiteSync, cloudSync };
    });

    ipcMain.handle('delete-user-group', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required to manage user groups.');
        }
        const nas = getScopedAdminNasClient();
        const opToken = SessionManager.getOperatorSessionToken();
        if (!nas) {
            throw new Error('NAS primary PostgREST connection is required to delete user groups.');
        }
        if (!opToken) {
            throw new Error('Unauthorized: Server-verified operator session token required.');
        }
        const { error } = await nas.rpc('erp_delete_user_group', {
            p_session_token: opToken,
            p_group_id: Number(id),
        });
        if (error) throw new Error(formatRpcErrorMessage(error, 'Failed to delete user group.'));
        return { success: true };
    });

    // ═══ NOTIFICATIONS ════════════════════════════════════════════════════════
    ipcMain.handle('get-notifications', async (_e, requestedUserId?: number) => {
        const session = SessionManager.getSession();
        if (!session) return [];
        const sessionUid = Number(session.userId || session.id || 0);
        const requestedUid = Number(requestedUserId);
        const userId = isSessionAdminOrSuper(session) && Number.isInteger(requestedUid) && requestedUid > 0
            ? requestedUid
            : sessionUid;
        if (!Number.isInteger(userId) || userId <= 0) return [];

        try {
            const sevenDaysAgo = new Date();
            sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
            await supabase.from('notifications').delete().lt('created_at', sevenDaysAgo.toISOString());
        } catch (err) {
            // Silently ignore cleanup errors when offline
        }

        try {
            const { data, error } = await supabase.from('notifications')
                .select('*')
                .or(`recipient_id.eq.${userId},recipient_id.is.null`)
                .order('created_at', { ascending: false })
                .limit(100);
            if (error) {
                console.warn('[NOTIFICATIONS] Fetch warning:', error.message || error);
                return [];
            }
            const rows = decryptRows(data || []);
            const senderMap = await fetchUserFullNamesById(supabase, rows.map((n: any) => n?.sender_id));
            return rows.map((n: any) => {
                const sid = Number(n?.sender_id);
                return {
                    ...n,
                    sender_name: Number.isInteger(sid) && sid > 0 ? (senderMap.get(sid) || null) : null
                };
            });
        } catch (err: any) {
            console.warn('[NOTIFICATIONS] Network/DNS unreachable, returning empty list:', err.message || err);
            return [];
        }
    });

    ipcMain.handle('clear-all-notifications', async (_e, _userId?: number) => {
        const session = requireSession();
        const userId = Number(session.id);
        const { error } = await supabase.from('notifications')
            .delete()
            .eq('recipient_id', userId);
        if (error) throw error;
        return { success: true };
    });

    ipcMain.handle('send-notification', async (_e, notification: any) => {
        const session = requireSession();
        const { title, message, recipientIds, actionPath, actionLabel, metadata, notificationKey } = notification;
        const baseRow = {
            title,
            message,
            sender_id: Number(session.id),
            action_path: actionPath || null,
            action_label: actionLabel || null,
            notification_key: notificationKey || null,
            metadata: metadata || {},
        };
        if (!recipientIds || recipientIds.length === 0) {
            const { data, error } = await supabase.from('notifications').insert({ ...baseRow, recipient_id: null }).select('id').single();
            if (error) throw error;
            return { success: true, id: data.id };
        }
        const rows = recipientIds.map((rid: number) => ({ ...baseRow, recipient_id: rid }));
        const { error } = await supabase.from('notifications').insert(rows);
        if (error) throw error;
        return { success: true, count: recipientIds.length };
    });

    ipcMain.handle('mark-notification-read', async (_e, id: number) => {
        const session = requireSession();
        const userId = Number(session.id);
        await supabase.from('notifications').update({ is_read: true }).eq('id', id).eq('recipient_id', userId);
        return { success: true };
    });

    ipcMain.handle('mark-all-notifications-read', async (_e, _userId?: number) => {
        const session = requireSession();
        const userId = Number(session.id);
        await supabase.from('notifications').update({ is_read: true }).eq('recipient_id', userId).eq('is_read', false);
        return { success: true };
    });

    ipcMain.handle('delete-notification', async (_e, id: number) => {
        const session = requireSession();
        const userId = Number(session.id);
        await supabase.from('notifications').delete().eq('id', id).eq('recipient_id', userId);
        return { success: true };
    });

    // ═══ FILE PICKERS ═════════════════════════════════════════════════════════
    ipcMain.handle('pick-image', async () => {
        requireSession();
        const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'] }] });
        if (result.canceled || result.filePaths.length === 0) return null;
        
        const filePath = result.filePaths[0];
        try {
            return await uploadOptimizedImage(fs.readFileSync(filePath), path.basename(filePath, path.extname(filePath)) || 'product');
        } catch (e: any) {
            console.error('[IPC] Product image upload failed:', e);
            throw new Error(`Upload failed: ${e?.message || 'Storage upload error'}`);
        }
    });

    ipcMain.handle('pick-chat-file', async () => {
        requireSession();
        const result = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'All Files', extensions: ['*'] }, { name: 'Images', extensions: ['jpg', 'png', 'gif', 'webp'] }, { name: 'Docs', extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'txt'] }] });
        if (result.canceled || result.filePaths.length === 0) return null;
        return { path: result.filePaths[0], name: path.basename(result.filePaths[0]) };
    });


    // ═══ REPORTS ════════════════════════════════════════════════════════

    ipcMain.handle('report-trial-balance', async () => {
        requireSession();
        const { data: ledgers } = await supabase.from('ledgers').select('id,name,opening_balance,opening_balance_type,group:groups(name,nature)').order('name');
        const { data: entries } = await supabase.from('voucher_entries').select('ledger_id,amount,type');
        const entryMap: Record<number, { dr: number; cr: number }> = {};
        for (const e of (entries || [])) {
            if (!entryMap[e.ledger_id]) entryMap[e.ledger_id] = { dr: 0, cr: 0 };
            if (e.type === 'Dr') entryMap[e.ledger_id].dr += e.amount; else entryMap[e.ledger_id].cr += e.amount;
        }
        return (ledgers || []).map((l: any) => ({ ...l, group_name: l.group?.name, nature: l.group?.nature, total_debit: entryMap[l.id]?.dr || 0, total_credit: entryMap[l.id]?.cr || 0 }));
    });

    ipcMain.handle('report-balance-sheet', async () => {
        requireSession();
        const { data } = await supabase.from('ledgers').select('id,name,opening_balance,opening_balance_type,group:groups!inner(name,nature)').in('groups.nature', ['Assets', 'Liabilities']).order('name');
        const { data: entries } = await supabase.from('voucher_entries').select('ledger_id,amount,type');
        const em: Record<number, { dr: number; cr: number }> = {};
        for (const e of (entries || [])) { if (!em[e.ledger_id]) em[e.ledger_id] = { dr: 0, cr: 0 }; if (e.type === 'Dr') em[e.ledger_id].dr += e.amount; else em[e.ledger_id].cr += e.amount; }
        return decryptRows(data || []).map((l: any) => ({ ...l, group_name: l.group?.name, nature: l.group?.nature, total_debit: em[l.id]?.dr || 0, total_credit: em[l.id]?.cr || 0 }));
    });

    ipcMain.handle('report-profit-and-loss', async () => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        const canViewReports = isSessionAdminOrSuper(session)
            || !!session.permissions?.['read_accounts']
            || ['accountant', 'auditor', 'make_auditor', 'manager'].includes(role);
        if (!canViewReports) {
            throw new Error('Unauthorized: Accounts access required');
        }
        const { data } = await supabase.from('ledgers').select('id,name,opening_balance,opening_balance_type,group:groups!inner(name,nature)').in('groups.nature', ['Income', 'Expenses']).order('name');
        const { data: entries } = await supabase.from('voucher_entries').select('ledger_id,amount,type');
        const em: Record<number, { dr: number; cr: number }> = {};
        for (const e of (entries || [])) { if (!em[e.ledger_id]) em[e.ledger_id] = { dr: 0, cr: 0 }; if (e.type === 'Dr') em[e.ledger_id].dr += e.amount; else em[e.ledger_id].cr += e.amount; }
        return decryptRows(data || []).map((l: any) => ({ ...l, group_name: l.group?.name, nature: l.group?.nature, total_debit: em[l.id]?.dr || 0, total_credit: em[l.id]?.cr || 0 }));
    });

    ipcMain.handle('report-stock-summary', async () => {
        requireSession();
        const { data: products } = await supabase.from('products').select('id,name,sku,category,quantity,purchase_price,selling_price,image_path,unit:units(symbol)').order('name');
        const { data: pbi } = await supabase.from('purchase_bill_items').select('product_id,qty,amount');
        const pbiMap: Record<number, { qty: number; value: number }> = {};
        for (const i of (pbi || [])) { if (!pbiMap[i.product_id]) pbiMap[i.product_id] = { qty: 0, value: 0 }; pbiMap[i.product_id].qty += i.qty || 0; pbiMap[i.product_id].value += i.amount || 0; }
        return (products || []).map((p: any) => ({ ...p, unit_symbol: p.unit?.symbol || null, purchased_qty: pbiMap[p.id]?.qty || 0, purchased_value: pbiMap[p.id]?.value || 0 }));
    });

    ipcMain.handle('report-day-book', async (_e, params) => {
        requireSession();
        const { fromDate, toDate } = params || {};
        let q = supabase.from('vouchers').select('id,voucher_type,voucher_number,date,narration,total_amount,voucher_entries(amount,type,ledger:ledgers(name))').order('date', { ascending: false }).order('id', { ascending: false });
        if (fromDate && toDate) q = q.gte('date', fromDate).lte('date', toDate);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []).flatMap((v: any) =>
            (v.voucher_entries || []).map((e: any) => ({ id: v.id, voucher_type: v.voucher_type, voucher_number: v.voucher_number, date: v.date, narration: v.narration, total_amount: v.total_amount, entry_amount: e.amount, entry_type: e.type, ledger_name: e.ledger?.name || null }))
        );
    });


    // ═══ MAKE MODULE ══════════════════════════════════════════════════════

    ipcMain.handle('get-make-orders', async () => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase();
        const isAdmin = role === 'admin' || role === 'superadmin' || role === 'manager';

        const isSales = role === 'salesperson' || role === 'salesman' || role === 'sales';
        if (isSales && !session?.userId) return [];
        const isFactory = role === 'factory_manager' || role === 'factory manager' || role === 'factory';
        const isDesigner = role === 'furniture_designer' || role === 'furniture designer' || role === 'designer' || role === 'make_designer';
        const canSeeFactoryStagePhotos = isAdmin || isDesigner || isFactory;
        const canViewCost = isAdmin || isSales || isFactory || isDesigner || !!session?.permissions?.view_product_cost_price;
        const canViewSale = isAdmin || isDesigner || (!isSales && !isFactory && !!session?.permissions?.view_product_sale_price);
        const canViewBalance = isAdmin || isSales || isDesigner;
        const canViewMaxDiscount = isAdmin || (session?.permissions?.view_product_max_discount !== undefined ? !!session.permissions.view_product_max_discount : (role !== 'factory_manager' && role !== 'factory manager' && role !== 'factory'));

        const sanitizeOrder = (o: any) => {
            const copy = { ...o };
            // Sales users can follow production status and remarks but do not receive
            // factory progress imagery or its protected storage references.
            if (!canSeeFactoryStagePhotos) {
                delete copy.current_stage_photo;
                delete copy.stage_photo_url;
                delete copy.factory_photo_url;
                if (Array.isArray(copy.updates)) copy.updates = copy.updates.map((update: any) => { const { photo_url: _photo, photo_urls: _photos, image_url: _image, ...safe } = update; return safe; });
            }
            if (!canViewCost) {
                delete copy.cost_price;
                delete copy.total_cost_price;
                if (copy.custom_details && typeof copy.custom_details === 'object') {
                    const { cost_price: _c, total_cost: _tc, ...restDetails } = copy.custom_details;
                    copy.custom_details = restDetails;
                }
            }
            if (!canViewSale) {
                delete copy.sale_price;
                delete copy.custom_price;
                delete copy.final_price;
                delete copy.total_sale_price;
                delete copy.money_received;
                if (copy.custom_details && typeof copy.custom_details === 'object') {
                    const { subtotal: _s, final_price: _fp, money_received: _mr, ...restDetails } = copy.custom_details;
                    copy.custom_details = restDetails;
                }
            }
            if (!canViewBalance) {
                delete copy.amount_due;
                delete copy.payment_status;
                if (copy.custom_details && typeof copy.custom_details === 'object') {
                    const { amount_due: _ad, payment_status: _ps, ...restDetails } = copy.custom_details;
                    copy.custom_details = restDetails;
                }
            }
            if (!canViewSale && copy.custom_details && typeof copy.custom_details === 'object' && Array.isArray(copy.custom_details.items)) {
                copy.custom_details = {
                    ...copy.custom_details,
                    items: copy.custom_details.items.map((item: any) => {
                        const safeItem = { ...item };
                        delete safeItem.item_sale_price;
                        delete safeItem.unit_sale_price;
                        delete safeItem.sale_price;
                        delete safeItem.final_item_price;
                        delete safeItem.total_sale_price;
                        return safeItem;
                    })
                };
            }
            if (!canViewMaxDiscount) {
                delete copy.discount_type;
                delete copy.discount_value;
                delete copy.discount_amount;
                if (copy.custom_details && typeof copy.custom_details === 'object') {
                    const { discount_type: _dt, discount_value: _dv, discount_amount: _da, ...restDetails } = copy.custom_details;
                    copy.custom_details = restDetails;
                }
            }
            if (isFactory) {
                // Factory staff need manufacturing inputs and stage state, not sales
                // contacts, payment data, or customer delivery details.
                for (const field of ['customer_name', 'customer_phone', 'customer_email', 'shipping_address', 'delivery_address', 'location_landmark', 'receiver_name', 'receiver_phone', 'amount_due', 'payment_status', 'money_received', 'bill_id', 'bill_item_id']) delete copy[field];
            }
            return copy;
        };

        let orderQuery = supabase.from('make_orders').select('*').order('created_at', { ascending: false });
        if (isSales && session?.userId) orderQuery = orderQuery.eq('salesman_id', session.userId) as any;
        const { data, error } = await orderQuery;
        if (error) throw toError(error, 'Failed to fetch MAKE orders.');

        const visibleOrders = isFactory
            ? (data || []).filter((order: any) => order.approval_status === 'sales_approved' && (!Number(order.amount_due || 0) || order.admin_approval_status === 'approved'))
            : (data || []);
        const enrichedOrders = await enrichMakeOrders(supabase, visibleOrders);
        return enrichedOrders.map((o: any) => sanitizeOrder(o));
    });

    ipcMain.handle('get-salesmen', async () => {
        requireSession();
        // Query users in 'Salesman' or 'Salesperson' groups or with role 'salesman'/'salesperson'
        const { data: grps } = await supabase.from('user_groups').select('id, name').in('name', ['Salesman', 'Salesperson']);
        const groupIds = (grps || []).map((g: any) => g.id);

        let query = supabase.from('users').select('id, username, full_name, email, role, group_id').eq('is_active', 1);
        if (groupIds.length > 0) {
            query = query.or(`group_id.in.(${groupIds.join(',')}),role.in.(salesman,salesperson)`);
        } else {
            query = query.in('role', ['salesman', 'salesperson']);
        }
        const { data, error } = await query;
        if (error) {
            // Fallback query if .or syntax errors out
            const { data: fallbackUsers } = await supabase.from('users').select('id, username, full_name, email').in('role', ['salesman', 'salesperson']).eq('is_active', 1);
            return decryptRows(fallbackUsers || []);
        }
        return decryptRows(data || []);
    });

    // Note: approve-make-order is registered by registerMakeHandlers()

    ipcMain.handle('set-make-order-price', async (_e, { orderId, customPrice }: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const numericOrderId = Number(orderId);
        const numericCustomPrice = Number(customPrice);
        if (!Number.isInteger(numericOrderId) || numericOrderId <= 0) {
            throw new Error('Invalid order ID');
        }
        if (!Number.isFinite(numericCustomPrice) || numericCustomPrice <= 0) {
            throw new Error('Custom price must be a positive number');
        }
        const actor = session.fullName || session.username;
        const { data: order, error: fetchErr } = await supabase
            .from('make_orders')
            .select('*, bill:bills!make_orders_bill_id_fkey(invoice_number)')
            .eq('id', numericOrderId)
            .maybeSingle();
        if (fetchErr || !order) throw fetchErr || new Error('Order not found');

        const { data: orderItems } = await supabase
            .from('make_order_items')
            .select('*')
            .eq('order_id', numericOrderId)
            .order('id', { ascending: true });
        const itemsList = orderItems || [];
        const hasKnownItemCost = itemsList.length > 0 && Number(order.cost_price || 0) > 0 && itemsList.every((it: any) => Number(it.item_cost_price || 0) > 0);

        if (hasKnownItemCost) {
            const totalQty = Math.max(1, itemsList.reduce((sum: number, it: any) => sum + (Number(it.quantity) || 1), 0));
            const perUnitSale = Number((numericCustomPrice / totalQty).toFixed(2));
            const saveRes = await MakeOrderService.saveDesignerSpecsAndPricing({
                orderId: numericOrderId,
                costPrice: Number(order.cost_price),
                salePrice: numericCustomPrice,
                items: itemsList.map((it: any) => ({ ...it, item_sale_price: perUnitSale })),
                actorSession: {
                    userId: Number(session.id || (session as any).userId || 0),
                    username: session.username,
                    fullName: actor,
                    role: session.role,
                    permissions: session.permissions || {},
                },
                modificationReason: `Admin set custom price to ৳${numericCustomPrice}`,
            });
            if (!saveRes.success) {
                throw new Error(saveRes.error || 'Failed to update custom price');
            }
        } else {
            if (Number(order.cost_price || 0) > 0 && numericCustomPrice < Number(order.cost_price)) {
                throw new Error(`Sale price (৳${numericCustomPrice}) cannot be lower than verified manufacturing cost (৳${Number(order.cost_price)}).`);
            }
            const paymentFields = MakeOrderService.computeUpdatedPaymentFields(order, numericCustomPrice);
            const nextStatus = ['Pending', 'Awaiting Pricing', 'Awaiting Specs', ''].includes(String(order.status || ''))
                ? 'Pricing Done'
                : order.status;
            const { error: updateErr } = await supabase.from('make_orders').update({
                custom_price: numericCustomPrice,
                sale_price: numericCustomPrice,
                final_price: paymentFields.final_price,
                amount_due: paymentFields.amount_due,
                payment_status: paymentFields.payment_status,
                production_hold: paymentFields.production_hold,
                status: nextStatus,
                updated_at: new Date().toISOString()
            }).eq('id', numericOrderId);
            if (updateErr) throw updateErr;

            await supabase.from('make_order_updates').insert({
                order_id: numericOrderId,
                status: nextStatus,
                note: `Price set to ৳${numericCustomPrice}`,
                updated_by: actor
            });
        }

        // Notify the creator (designer)
        if (order) {
            const invoiceNumber = (order.bill as any)?.invoice_number || 'N/A';
            const quotedDesigner = quotePostgrestValue(order.designer_name);
            const { data: designer } = await supabase.from('users')
                .select('id')
                .or(`username.eq.${quotedDesigner},full_name.eq.${quotedDesigner}`)
                .maybeSingle();
            
            if (designer) {
                await supabase.from('notifications').insert({
                    title: 'Custom Price Updated',
                    message: `Custom price for "${order.furniture_name}" (Invoice: ${invoiceNumber}) has been set to ৳${numericCustomPrice}.`,
                    sender_id: Number(session.id),
                    recipient_id: designer.id,
                    action_path: '/billing',
                    action_label: 'Open Customizations',
                    metadata: { type: 'make_order', order_id: numericOrderId },
                });
            }
        }

        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                    win.webContents.send('data-updated', 'make_orders');
                    win.webContents.send('data-updated', 'notifications');
                }
            });
        } catch { }

        await writeAuditLog({
            module: 'Make',
            action: 'SET_ORDER_PRICE',
            entity_type: 'make_order',
            entity_id: numericOrderId,
            description: `Set price for order #${numericOrderId} to ৳${numericCustomPrice}`,
            new_value: { custom_price: numericCustomPrice },
            performed_by: actor,
        });

        return { success: true };
    });

    ipcMain.handle('mark-customization-paid', async (_e, { orderId, override }: any) => {
        const session = requireSession();
        const role = String(session.role || '').toLowerCase().trim();
        const canMarkPaid = isSessionAdminOrSuper(session)
            || ['manager', 'accountant', 'cashier', 'accounts_manager', 'accounts manager', 'salesperson', 'salesman', 'sales'].includes(role)
            || Boolean(session.permissions?.['record_make_payment'] || session.permissions?.['manage_billing'] || session.permissions?.['alter_bill']);
        if (!canMarkPaid) {
            throw new Error('Unauthorized: Insufficient permissions to mark customization orders paid');
        }
        const actor = session.fullName || session.username;
        const { data: order, error: fetchErr } = await supabase.from('make_orders').select('*').eq('id', Number(orderId)).maybeSingle();
        if (fetchErr || !order) throw new Error('Order not found');

        const orderTotal = Number(order.final_price ?? order.sale_price ?? order.custom_price ?? 0);
        const received = Number(order.money_received ?? 0);
        const dueAmount = Math.max(
            0,
            order.amount_due !== null && order.amount_due !== undefined
                ? Number(order.amount_due)
                : Number((orderTotal - received).toFixed(2))
        );

        if ((dueAmount > 0.005 || order.production_hold) && order.admin_approval_status !== 'approved') {
            throw new Error(
                `Cannot mark order #${orderId} paid/placed while an unpaid balance (৳${dueAmount.toLocaleString()}) or Production Hold remains without Administrator approval. Record payment or obtain Administrator approval first.`
            );
        }

        const approvalResult = await MakeOrderService.approveOrder({
            orderId: Number(orderId),
            actorSession: {
                userId: Number(session.id || (session as any).userId || 0),
                username: session.username,
                fullName: actor,
                role: session.role,
                permissions: session.permissions || {},
            },
            override: override ?? null,
            notes: 'Customization payment & approval verified',
        });
        if (!approvalResult.success) {
            throw new Error(approvalResult.error || `Cannot approve customization order #${orderId}`);
        }

        const { error: timelineErr } = await supabase.from('make_order_updates').insert({
            order_id: Number(orderId),
            status: 'Placed',
            note: 'Payment confirmed. Proceeding with order.',
            updated_by: actor
        });
        if (timelineErr) throw timelineErr;

        if (order.bill_id && order.bill_item_id) {
            const { data: item, error: itemFetchErr } = await supabase.from('bill_items').select('*').eq('id', order.bill_item_id).maybeSingle();
            if (itemFetchErr) throw itemFetchErr;
            const { data: bill, error: billFetchErr } = await supabase.from('bills').select('*').eq('id', order.bill_id).maybeSingle();
            if (billFetchErr) throw billFetchErr;

            if (item && bill) {
                const qty = Number(item.quantity) || 1;
                const newPrice = Number(order.custom_price || order.sale_price || 0) * qty;
                const oldPrice = Number(item.price || 0);
                const diff = newPrice - oldPrice;

                const { error: itemUpdErr } = await supabase.from('bill_items').update({
                    mrp: order.custom_price || order.sale_price,
                    price: newPrice
                }).eq('id', order.bill_item_id);
                if (itemUpdErr) throw itemUpdErr;

                const { error: billUpdErr } = await supabase.from('bills').update({
                    grand_total: Number(bill.grand_total || 0) + diff
                }).eq('id', order.bill_id);
                if (billUpdErr) throw billUpdErr;
            }
        }

        try {
            BrowserWindow.getAllWindows().forEach(win => {
                if (!win.isDestroyed()) {
                    win.webContents.send('data-updated', 'make_orders');
                    win.webContents.send('data-updated', 'bills');
                }
            });
        } catch { }

        await writeAuditLog({
            module: 'Make',
            action: 'MARK_PAID',
            entity_type: 'make_order',
            entity_id: Number(orderId),
            description: `Marked custom order #${orderId} as paid`,
            performed_by: actor,
        });

        return { success: true };
    });

    // Note: create-make-order is registered by registerMakeHandlers()

    ipcMain.handle('update-make-order-status', async (_e, { orderId, status, note, photoUrl }: any) => {
        const session = requireSession();
        const role = String(session.role || '').toLowerCase().trim();
        const canUpdateStatus = isSessionAdminOrSuper(session)
            || ['manager', 'factory_manager', 'factory manager', 'factory', 'furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)
            || Boolean(session.permissions?.['update_make_stage'] || session.permissions?.['manage_make_orders']);
        if (!canUpdateStatus) {
            throw new Error('Unauthorized: Insufficient permissions to update make order status');
        }
        const actor = session.fullName || session.username;
        const stageResult = await MakeProductionService.advanceOrderStage({
            orderId: Number(orderId),
            targetStage: String(status || '').trim(),
            note: typeof note === 'string' ? note : undefined,
            photoUrl: typeof photoUrl === 'string' ? photoUrl : null,
            actorName: actor,
            actorRole: String(session.role || ''),
            actorUserId: Number(session.id || (session as any).userId || 0),
        });
        if (!stageResult.success) {
            throw new Error(stageResult.error || `Cannot update order #${orderId} status to ${status}`);
        }
        await writeAuditLog({
            module: 'Make',
            action: 'UPDATE_STATUS',
            entity_type: 'make_order',
            entity_id: Number(orderId),
            description: `Updated status of order #${orderId} to ${stageResult.stage || status}`,
            new_value: { status: stageResult.stage || status, note },
            performed_by: actor,
        });
        return { success: true, stage: stageResult.stage };
    });

    ipcMain.handle('get-make-order-updates', async (_e, orderId) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase();
        if (['salesperson', 'salesman', 'sales'].includes(role)) {
            const { data: ownedOrder, error: ownerError } = await supabase.from('make_orders').select('id, salesman_id').eq('id', Number(orderId)).maybeSingle();
            if (ownerError || !ownedOrder || Number(ownedOrder.salesman_id) !== Number(session.userId)) throw new Error('Forbidden: you can only view progress for your own orders.');
        }
        const { data, error } = await supabase.from('make_order_updates').select('*').eq('order_id', orderId).order('created_at');
        if (error) throw error;
        const rows = decryptRows(data || []);
        if (['salesperson', 'salesman', 'sales'].includes(role)) {
            return rows.map((update: any) => { const { photo_url: _photo, photo_urls: _photos, image_url: _image, ...safe } = update; return safe; });
        }
        return rows;
    });

    // Note: delete-make-order and make-get-order-items are registered by registerMakeHandlers()

    ipcMain.handle('get-make-furniture-names', async () => {
        requireSession();
        const { data } = await supabase.from('make_orders').select('furniture_name').order('furniture_name');
        return [...new Set((data || []).map((r: any) => r.furniture_name))];
    });

    // ═══ PRINTERS ═════════════════════════════════════════════════════════

    ipcMain.handle('get-printers', async () => {
        try {
            const mainWin = BrowserWindow.getAllWindows()[0];
            if (!mainWin) return [];
            const printers = await mainWin.webContents.getPrintersAsync();
            return printers.map((p: any) => ({ name: p.name, isDefault: p.isDefault || p.status === 0 }));
        } catch { return []; }
    });

    // ═══ AUDIT LOG ════════════════════════════════════════════════════════

    ipcMain.handle('get-audit-log', async (_e, { module, limit }: any) => {
        const session = requireSession();
        const role = String(session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !['manager', 'auditor'].includes(role)) {
            throw new Error('Unauthorized: Admin or Auditor access required');
        }
        let q = supabase.from('system_audit_log').select('*').order('performed_at', { ascending: false }).limit(limit || 200);
        if (module) q = q.eq('module', module);
        const { data } = await q;
        return decryptRows(data || []);
    });


    // ═══ BILL ALTER APPROVAL ══════════════════════════════════════════════

    ipcMain.handle('stage-bill-alteration', async (_e, { billId, changes, reason }: any) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const { data: currentBill } = await supabase.from('bills').select('*').eq('id', billId).maybeSingle();
        const { data: items } = await supabase.from('bill_items').select('*').eq('bill_id', billId);
        const snapshot = { ...currentBill, items: items || [] };
        const { data, error } = await supabase.from('bill_audit').insert({
            bill_id: billId,
            field_changed: 'items',
            old_value: JSON.stringify(snapshot),
            staged_data: JSON.stringify(changes),
            alter_reason: reason || '',
            alter_status: 'pending_approval',
            changed_by: actor
        }).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'Billing',
            action: 'BILL_ALTER_REQUESTED',
            entity_type: 'bill',
            entity_id: billId,
            description: `Alteration requested by ${actor}. Reason: ${reason}`,
            old_value: snapshot,
            new_value: changes,
            performed_by: actor
        });
        return { success: true, audit_id: data.id };
    });

    ipcMain.handle('get-pending-alterations', async () => {
        requireSession();
        const { data, error } = await supabase.from('bill_audit').select('*, bill:bills(invoice_number, customer:billing_customers(name))').eq('alter_status', 'pending_approval').order('changed_at', { ascending: false });
        if (error) throw error;
        return (data || []).map((r: any) => ({ 
            ...r, 
            invoice_number: decryptField(r.bill?.invoice_number) || r.bill?.invoice_number, 
            customer_name: decryptField(r.bill?.customer?.name) || r.bill?.customer?.name 
        }));
    });

    ipcMain.handle('approve-alteration', async (_e, { auditId }: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { data: audit } = await supabase.from('bill_audit').select('*').eq('id', auditId).maybeSingle();
        if (!audit?.staged_data) throw new Error('Alteration not found');
        const staged = JSON.parse(audit.staged_data);
        const items: any[] = staged.items || [];
        const { error: delItemsErr } = await supabase.from('bill_items').delete().eq('bill_id', audit.bill_id);
        if (delItemsErr) throw delItemsErr;
        if (items.length) {
            const { error: insItemsErr } = await supabase.from('bill_items').insert(items.map((i: any) => ({ bill_id: audit.bill_id, product_id: i.product_id || null, product_name: i.product_name, sku: i.sku || '', quantity: i.quantity, mrp: i.mrp, discount_pct: i.discount_pct || 0, discount_amt: i.discount_amt || 0, price: i.price })));
            if (insItemsErr) throw insItemsErr;
            const subtotal = items.reduce((s: number, i: any) => s + i.mrp * i.quantity, 0);
            const discountTotal = items.reduce((s: number, i: any) => s + (i.discount_amt || 0), 0);
            const { error: billUpdErr } = await supabase.from('bills').update({ 
                subtotal, 
                discount_total: discountTotal, 
                grand_total: staged.grand_total || (subtotal - discountTotal),
                is_altered: true 
            }).eq('id', audit.bill_id);
            if (billUpdErr) throw billUpdErr;
        }
        const { error: auditUpdErr } = await supabase.from('bill_audit').update({ alter_status: 'approved', reviewed_by: actor, reviewed_at: new Date().toISOString() }).eq('id', auditId);
        if (auditUpdErr) throw auditUpdErr;
        await writeAuditLog({ module: 'Billing', action: 'BILL_ALTER_APPROVED', entity_type: 'bill', entity_id: audit.bill_id, description: `Approved by ${actor}`, performed_by: actor });
        return { success: true };
    });

    ipcMain.handle('reject-alteration', async (_e, { auditId, rejectReason }: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { data: audit } = await supabase.from('bill_audit').select('bill_id,alter_reason').eq('id', auditId).maybeSingle();
        const { error: rejectErr } = await supabase.from('bill_audit').update({ alter_status: 'rejected', reviewed_by: actor, reviewed_at: new Date().toISOString(), alter_reason: `${audit?.alter_reason || ''} | Rejected: ${rejectReason || ''}` }).eq('id', auditId);
        if (rejectErr) throw rejectErr;
        await writeAuditLog({ module: 'Billing', action: 'BILL_ALTER_REJECTED', entity_type: 'bill', entity_id: audit?.bill_id, description: `Rejected by ${actor}. Reason: ${rejectReason}`, performed_by: actor });
        return { success: true };
    });

    // ═══ SHIPPING ═════════════════════════════════════════════════════════

    ipcMain.handle('add-bill-shipping', async (_e, data: any) => {
        requireSession();
        // Since create-bill uses the write-queue, the bill_id might not exist yet if we query Supabase immediately.
        // We queue this shipping record to insert roughly after the bill is written.
        // Handled entirely by processEntry() in write-queue.ts to survive app restarts.
        enqueue({
            table: 'bill_shipping',
            operation: 'custom',
            data: data
        });

        // Return immediate success to unblock the UI since it's queued
        return { success: true, queued: true };
    });

    ipcMain.handle('get-bill-shipping', async (_e, billId: number) => {
        requireSession();
        const { data } = await supabase.from('bill_shipping').select('*').eq('bill_id', billId).maybeSingle();
        return data || null;
    });

    ipcMain.handle('get-all-shipments', async (_e, { status }: any = {}) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        const shippingRoles = ['admin', 'superadmin', 'manager', 'accounts_manager', 'store_manager', 'logistics'];
        if (!shippingRoles.includes(role) && session.permissions?.manage_shipping !== true) throw new Error('Forbidden: shipping access is required.');
        let q = supabase.from('bill_shipping').select('*, bill:bills(invoice_number,grand_total,created_at,customer:billing_customers(name,phone)), make_order:make_orders!bill_shipping_make_order_id_fkey(order_number,sale_price,created_at,customer_name,customer_phone)').order('created_at', { ascending: false });
        if (status) q = q.eq('status', status);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []).map((s: any) => ({ 
            ...decryptObject(s), 
            invoice_number: decryptField(s.bill?.invoice_number) || s.bill?.invoice_number || s.make_order?.order_number || (s.make_order_id ? `MAKE-${s.make_order_id}` : ''),
            grand_total: s.bill?.grand_total ?? s.make_order?.sale_price ?? null,
            bill_date: s.bill?.created_at || s.make_order?.created_at,
            customer_name: decryptField(s.bill?.customer?.name) || s.bill?.customer?.name || s.make_order?.customer_name || s.ship_to_name,
            customer_phone: decryptField(s.bill?.customer?.phone) || s.bill?.customer?.phone || s.make_order?.customer_phone || s.ship_to_phone
        }));
    });

    ipcMain.handle('get-shipment-history', async (_e, shipmentId: number) => {
        requireSession();
        const { data } = await supabase.from('shipping_status_log').select('*').eq('shipment_id', shipmentId).order('created_at');
        return decryptRows(data || []);
    });

    ipcMain.handle('update-shipment-status', async (_e, { shipmentId, billId, makeOrderId, status, note, imageBase64 }: any) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const actorRole = session.role;
        const role = String(session.role || '').toLowerCase().trim();
        const allowedByRole: Record<string, string[]> = {
            accounts_manager: ['paid'],
            store_manager: ['packaging', 'ready_to_ship'],
            logistics: ['out_for_delivery', 'delivered'],
            admin: ['paid', 'packaging', 'ready_to_ship', 'out_for_delivery', 'delivered'],
            superadmin: ['paid', 'packaging', 'ready_to_ship', 'out_for_delivery', 'delivered'],
            manager: ['paid', 'packaging', 'ready_to_ship', 'out_for_delivery', 'delivered']
        };
        if (!(allowedByRole[role] || []).includes(status) && session.permissions?.manage_shipping !== true) throw new Error('Forbidden: your user group cannot update this shipment stage.');
        const { data: shipment, error: shipmentError } = await supabase.from('bill_shipping').select('id,bill_id,make_order_id,status').eq('id', shipmentId).maybeSingle();
        if (shipmentError || !shipment) throw shipmentError || new Error('Shipment not found.');
        const validNext: Record<string, string[]> = {
            pending_payment: ['paid'], paid: ['packaging'], packaging: ['ready_to_ship'],
            ready_to_ship: ['out_for_delivery'], out_for_delivery: ['delivered'], delivered: []
        };
        if (!(validNext[shipment.status] || []).includes(status)) throw new Error(`Invalid shipping transition from ${shipment.status} to ${status}.`);
        let imagePath: string | null = null;
        if (imageBase64) {
            const matches = String(imageBase64).match(/^data:(image\/[A-Za-z0-9.+-]+);base64,(.+)$/);
            if (!matches) throw new Error('Shipment evidence must be a valid image.');
            const imageBuffer = Buffer.from(matches[2], 'base64');
            if (!imageBuffer.length || imageBuffer.length > 15 * 1024 * 1024) throw new Error('Shipment image must be 15 MB or smaller.');
            const magic = MakeCadService.validateBufferMagicBytes(imageBuffer, matches[1].split('/')[1]);
            if (!magic.isValid) throw new Error(magic.error || 'Shipment image failed validation.');
            imagePath = await uploadOptimizedImage(imageBuffer, `ship_${shipmentId}_${status}`);
        }
        const effectiveMakeOrderId = makeOrderId || shipment.make_order_id || null;
        const effectiveBillId = billId || shipment.bill_id || null;
        if (effectiveMakeOrderId && ['out_for_delivery', 'delivered'].includes(status)) {
            const targetStage = status === 'delivered' ? 'Delivered' : 'Ready to Ship';
            const { data: makeOrder, error: makeFetchErr } = await supabase
                .from('make_orders')
                .select('id, status, production_hold, admin_approval_status, approval_status, amount_due')
                .eq('id', effectiveMakeOrderId)
                .maybeSingle();
            if (makeFetchErr || !makeOrder) {
                throw makeFetchErr || new Error('Linked MAKE order not found.');
            }
            if (makeOrder.production_hold && makeOrder.admin_approval_status !== 'approved') {
                throw new Error('Cannot ship or deliver a MAKE order while Production Hold is active without Administrator approval.');
            }
            if (makeOrder.approval_status !== 'sales_approved' || (Number(makeOrder.amount_due || 0) > 0 && makeOrder.admin_approval_status !== 'approved')) {
                throw new Error('Cannot ship or deliver a MAKE order without Sales approval and payment/admin release.');
            }
            const stageCheck = MakeProductionService.validateTransition(makeOrder.status, targetStage, {
                productionHold: makeOrder.production_hold,
                adminApprovalStatus: makeOrder.admin_approval_status
            });
            if (!stageCheck.allowed) {
                throw new Error(stageCheck.error || `Cannot transition linked MAKE order to ${targetStage}.`);
            }
        }
        const upd: any = { status, updated_by: actor, updated_at: new Date().toISOString() };
        if (imagePath) upd.packaging_image_path = imagePath;
        if (note) upd.delivery_note = note;
        const { error: updateError } = await supabase.from('bill_shipping').update(upd).eq('id', shipmentId);
        if (updateError) throw updateError;
        const { error: logError } = await supabase.from('shipping_status_log').insert({ shipment_id: shipmentId, bill_id: effectiveBillId, make_order_id: effectiveMakeOrderId, status, note: note || '', image_path: imagePath, updated_by: actor, updated_by_role: actorRole });
        if (logError) throw logError;
        if (effectiveMakeOrderId && ['out_for_delivery', 'delivered'].includes(status)) {
            const orderStage = status === 'delivered' ? 'Delivered' : 'Ready to Ship';
            const stageResult = await MakeProductionService.advanceOrderStage({
                orderId: Number(effectiveMakeOrderId),
                targetStage: orderStage,
                note: note || (status === 'delivered' ? 'Logistics marked shipment delivered.' : 'Logistics dispatched the order.'),
                photoUrl: imagePath,
                actorName: actor,
                actorRole: String(actorRole || ''),
                actorUserId: Number(session.id || (session as any).userId || 0),
            });
            if (!stageResult.success) {
                throw new Error(stageResult.error || `Failed to advance linked MAKE order to ${orderStage}.`);
            }
        }
        await writeAuditLog({ module: 'Shipping', action: 'SHIPPING_STATUS_UPDATED', entity_type: 'shipment', entity_id: shipmentId, description: `Status → "${status}" by ${actor}`, new_value: { status, note }, performed_by: actor });
        return { success: true };
    });

    ipcMain.handle('upload-packaging-image', async (_e, { shipmentId, billId, imageBase64 }: any) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const actorRole = session.role;
        try {
            const buffer = Buffer.from(imageBase64.replace(/^data:image\/\w+;base64,/, ''), 'base64');
            const imgPath = await uploadOptimizedImage(buffer, `ship_${shipmentId}`);
            await supabase.from('bill_shipping').update({ packaging_image_path: imgPath, updated_by: actor, status: 'ready_to_ship', updated_at: new Date().toISOString() }).eq('id', shipmentId);
            await supabase.from('shipping_status_log').insert({ shipment_id: shipmentId, bill_id: billId, status: 'ready_to_ship', note: 'Packaging photo uploaded, ready to ship', image_path: imgPath, updated_by: actor, updated_by_role: actorRole });
            await writeAuditLog({ module: 'Shipping', action: 'PACKAGING_IMAGE_UPLOADED', entity_type: 'shipment', entity_id: shipmentId, description: `Photo uploaded by ${actor}`, performed_by: actor });
            return { success: true, imagePath: imgPath };
        } catch (e: any) { return { success: false, error: e.message }; }
    });

    // ═══ LICENSE ══════════════════════════════════════════════════════════

    ipcMain.handle('get-machine-id', async () => licenseManager.getMachineId());
    ipcMain.handle('check-license', async () => licenseManager.isLicensed());
    ipcMain.handle('activate-license', async (_e, key: string) => {
        if (!key || typeof key !== 'string')
            return { success: false, error: 'Invalid license key format' };

        const cleanKey = key.replace(/\s+/g, '');
        if (cleanKey.length < 10)
            return { success: false, error: 'Invalid license key format' };

        // Step 1: Validate the license key against this machine's hardware ID
        const result = licenseManager.saveLicense(cleanKey);
        if (!result.success) return result;

        // Step 2: On successful activation, bootstrap public Supabase client
        // configuration (URL + anon key). No LE_GENERATION_SECRET required.
        const credResult = bootstrapPublicClientConfig();
        if (!credResult) {
            console.warn('[LICENSE] License activated but Supabase client configuration bootstrap failed.');
        }

        return { success: true, credentialsDecrypted: credResult };
    });


    // ═══ DB MONITORING ════════════════════════════════════════════════════

    ipcMain.handle('get-db-monitoring', async () => {
        requireSuperadmin();
        const [products, bills, users, vouchers, makeOrders] = await Promise.all([
            supabase.from('products').select('id', { count: 'exact', head: true }),
            supabase.from('bills').select('id', { count: 'exact', head: true }),
            supabase.from('users').select('id', { count: 'exact', head: true }),
            supabase.from('vouchers').select('id', { count: 'exact', head: true }),
            supabase.from('make_orders').select('id', { count: 'exact', head: true }),
        ]);
        return { products: products.count || 0, bills: bills.count || 0, users: users.count || 0, vouchers: vouchers.count || 0, makeOrders: makeOrders.count || 0, lastChecked: new Date().toISOString() };
    });

    // ═══ DB BACKUP (Supabase JSON export) ═════════════════════════════════

    function getBackupDir(): string {
        const d = path.join(app.getPath('userData'), 'backups');
        if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
        return d;
    }

    ipcMain.handle('create-db-backup', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        const actor = session.fullName || session.username;
        try {
            const tables = ['groups', 'ledgers', 'vouchers', 'voucher_entries', 'products', 'bills', 'bill_items', 'billing_customers', 'purchase_bills', 'purchase_bill_items', 'users', 'notifications'];
            const backup: Record<string, any[]> = {};
            for (const t of tables) { const { data } = await supabase.from(t).select('*'); backup[t] = data || []; }
            const ts = new Date().toISOString().replace(/[:.]/g, '-').substring(0, 19);
            const backupFile = path.join(getBackupDir(), `le-soft-backup-${ts}.json`);
            fs.writeFileSync(backupFile, JSON.stringify(backup, null, 2), 'utf-8');
            const files = fs.readdirSync(getBackupDir()).filter((f: string) => f.startsWith('le-soft-backup-') && f.endsWith('.json')).sort().reverse();
            files.slice(10).forEach((f: string) => { try { fs.unlinkSync(path.join(getBackupDir(), f)); } catch { } });
            await writeAuditLog({
                module: 'Database',
                action: 'BACKUP_CREATED',
                entity_type: 'database',
                description: `Backup created: ${path.basename(backupFile)}`,
                performed_by: actor,
            });
            return { success: true, path: backupFile, time: new Date().toISOString() };
        } catch (e: any) { return { success: false, error: e.message }; }
    });

    ipcMain.handle('list-db-backups', async () => {
        requireSuperadmin();
        try {
            return fs.readdirSync(getBackupDir()).filter((f: string) => f.startsWith('le-soft-backup-') && f.endsWith('.json')).map((f: string) => { const st = fs.statSync(path.join(getBackupDir(), f)); return { name: f, size: st.size, date: st.mtime.toISOString() }; }).sort((a: any, b: any) => b.date.localeCompare(a.date));
        } catch { return []; }
    });

    ipcMain.handle('restore-db-backup', async (_e, backupName: string) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        const actor = session.fullName || session.username;
        try {
            if (typeof backupName !== 'string' || !/^[a-zA-Z0-9._-]+\.json$/.test(backupName)) {
                return { success: false, error: 'Invalid backup filename.' };
            }
            const backupDir = path.resolve(getBackupDir());
            const backupPath = path.resolve(backupDir, backupName);
            if (!backupPath.startsWith(backupDir + path.sep)) {
                return { success: false, error: 'Unauthorized backup path.' };
            }
            if (!fs.existsSync(backupPath)) return { success: false, error: 'Backup file not found' };
            const backup = JSON.parse(fs.readFileSync(backupPath, 'utf-8'));
            for (const [table, rows] of Object.entries(backup)) {
                if (!Array.isArray(rows) || rows.length === 0) continue;
                try { await supabase.from(table).upsert(rows as any[]); } catch { }
            }
            await writeAuditLog({
                module: 'Database',
                action: 'BACKUP_RESTORED',
                entity_type: 'database',
                description: `Backup restored from: ${backupName}`,
                performed_by: actor,
            });
            return { success: true, message: 'Cloud data restored from backup.' };
        } catch (e: any) { return { success: false, error: e.message }; }
    });

    // ═══ WOOCOMMERCE CSV IMPORT ════════════════════════════════════════════

    function parseCSVLine(line: string): string[] {
        const result: string[] = []; let current = ''; let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQuotes) { if (ch === '"' && line[i + 1] === '"') { current += '"'; i++; } else if (ch === '"') { inQuotes = false; } else { current += ch; } }
            else { if (ch === '"') { inQuotes = true; } else if (ch === ',') { result.push(current); current = ''; } else { current += ch; } }
        }
        result.push(current); return result;
    }
    function stripHTML(html: string) { return html.replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/&nbsp;/g, ' ').trim(); }

    ipcMain.handle('import-woocommerce-csv', async (_e, csvFilePath: string) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        try {
            let raw = fs.readFileSync(csvFilePath, 'utf-8');
            if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);
            const lines: string[] = []; let cur = ''; let inQ = false;
            for (const ch of raw) { if (ch === '"') inQ = !inQ; if ((ch === '\n' || ch === '\r') && !inQ) { if (cur.trim()) lines.push(cur); cur = ''; } else if (ch !== '\r' || inQ) { cur += ch; } }
            if (cur.trim()) lines.push(cur);
            if (lines.length < 2) return { imported: 0, skipped: 0, errors: ['CSV has no data rows'] };
            const headers = parseCSVLine(lines[0]);
            const col = (n: string) => headers.indexOf(n);
            const iTitle = col('post_title'), iSku = col('sku'), iPrice = col('regular_price'), iSalePrice = col('sale_price'), iStock = col('stock'), iParent = col('post_parent'), iExcerpt = col('post_excerpt'), iImages = col('images'), iCategory = col('tax:product_cat'), iType = col('tax:product_type');
            // Ensure unit
            let unitId: number;
            const { data: uRow } = await supabase.from('units').select('id').or(`symbol.eq.pcs,name.eq.Pieces`).maybeSingle();
            if (uRow) { unitId = uRow.id; } else { const { data: nu } = await supabase.from('units').insert({ name: 'Pieces', symbol: 'pcs', precision: 0, company_id: 1 }).select('id').single(); unitId = nu!.id; }
            const { data: existingGroups } = await supabase.from('stock_groups').select('id,name');
            const categoryMap: Map<string, number> = new Map();
            (existingGroups || []).forEach((g: any) => categoryMap.set(g.name.toLowerCase(), g.id));
            const allCats = new Set<string>();
            for (let i = 1; i < lines.length; i++) { const f = parseCSVLine(lines[i]); if (iCategory >= 0 && f[iCategory]) { f[iCategory].split('|').forEach((c: string) => c.split('>').forEach((p: string) => { if (p.trim()) allCats.add(p.trim()); })); } }
            for (const cat of allCats) { if (!categoryMap.has(cat.toLowerCase())) { const { data: ng } = await supabase.from('stock_groups').insert({ name: cat, company_id: 1 }).select('id').single(); if (ng) categoryMap.set(cat.toLowerCase(), ng.id); } }
            let imported = 0, skipped = 0; const errors: string[] = [];
            const insertRows: any[] = [];
            for (let i = 1; i < lines.length; i++) {
                try {
                    const f = parseCSVLine(lines[i]);
                    const title = f[iTitle]?.trim(); if (!title) { skipped++; continue; }
                    const parent = f[iParent]?.trim(); if (parent && parent !== '' && parent !== '0') { skipped++; continue; }
                    const pType = iType >= 0 ? f[iType]?.trim().toLowerCase() : ''; if (pType === 'variation') { skipped++; continue; }
                    const sku = f[iSku]?.trim() || '';
                    const price = parseFloat(f[iPrice]?.trim() || f[iSalePrice]?.trim() || '0') || 0;
                    const stock = parseInt(f[iStock]?.trim() || '0') || 0;
                    const description = iExcerpt >= 0 ? stripHTML(f[iExcerpt] || '').substring(0, 500) : '';
                    let imagePath = ''; if (iImages >= 0 && f[iImages]) { imagePath = f[iImages].trim().split('|')[0].trim().split('!')[0].trim(); }
                    const category = iCategory >= 0 ? (f[iCategory]?.trim() || '').replace(/\|/g, ', ') : '';
                    let stockGroupId: number | null = null;
                    if (iCategory >= 0 && f[iCategory]) { const first = f[iCategory].split('|')[0].split('>').map((s: string) => s.trim()).filter(Boolean); const primary = first[first.length - 1]; if (primary && categoryMap.has(primary.toLowerCase())) stockGroupId = categoryMap.get(primary.toLowerCase()) || null; }
                    insertRows.push({ name: title, sku, category, purchase_price: 0, selling_price: price, tax_rate: 0, description, unit_id: unitId, stock_group_id: stockGroupId, company_id: 1, image_path: imagePath, quantity: stock });
                    imported++;
                } catch (e: any) { errors.push(`Row ${i}: ${e.message}`); skipped++; }
            }
            if (insertRows.length) { const { error } = await supabase.from('products').insert(insertRows); if (error) return { imported: 0, skipped: lines.length - 1, errors: [error.message] }; }
            await writeAuditLog({
                module: 'Inventory',
                action: 'IMPORT_WOOCOMMERCE_CSV',
                entity_type: 'product',
                description: `Imported ${imported} products from WooCommerce CSV (${skipped} skipped)`,
                performed_by: actor,
            });
            return { imported, skipped, errors: errors.slice(0, 20) };
        } catch (e: any) { return { imported: 0, skipped: 0, errors: [e.message] }; }
    });

    // ═══ BULK SYNC TO WEBSITE ═════════════════════════════════════════════

    ipcMain.handle('sync-products-to-website', async () => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        if (!mysqlPool) return { success: false, error: 'MySQL not connected', synced: 0, failed: 0 };
        const { data: rows } = await supabase.from('products').select('id,name,sku,category,selling_price,description,image_path,quantity');
        if (!rows || rows.length === 0) return { success: true, synced: 0, failed: 0 };
        let synced = 0, failed = 0;
        for (const row of rows) { try { await syncProductToMySQL({ localId: row.id, name: row.name, sku: row.sku || '', category: row.category || '', sellingPrice: row.selling_price || 0, description: row.description || '', imagePath: row.image_path || '', quantity: row.quantity || 0 }); synced++; } catch { failed++; } }
        await writeAuditLog({
            module: 'Inventory',
            action: 'SYNC_PRODUCTS_TO_WEBSITE',
            entity_type: 'product',
            description: `Synced ${synced} products to website MySQL (${failed} failed)`,
            performed_by: actor,
        });
        return { success: true, synced, failed, total: rows.length };
    });

    // ═══ DEVICE MONITORING ════════════════════════════════════════════════

    ipcMain.handle('get-connected-devices', async () => {
        requireSession();
        return getConnectedDevices();
    });
    ipcMain.handle('set-backup-node', async (_e, isBackup: boolean) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        return setBackupNode(isBackup);
    });
    ipcMain.handle('get-device-id', async () => licenseManager.getMachineId());

    // ═══ APP / AUTO-UPDATE ════════════════════════════════════════════════

    ipcMain.handle('restart-app', () => { app.relaunch(); app.exit(); });

    // ═══ NETWORK CONFIG (no-op stubs for Supabase-first mode) ═════════════
    ipcMain.handle('get-network-config', async () => {
        requireSuperadmin();
        return {};
    });
    ipcMain.handle('save-network-config', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Unauthorized: Super Admin access required');
        }
        return { success: true };
    });
    ipcMain.handle('test-server-connection', async () => {
        requireSuperadmin();
        return { success: false, error: 'Network configuration check is managed automatically.' };
    });
    ipcMain.handle('get-local-ip', async () => {
        const ifaces = os.networkInterfaces();
        for (const name of Object.keys(ifaces)) { for (const iface of ifaces[name] || []) { if (iface.family === 'IPv4' && !iface.internal) return iface.address; } }
        return '127.0.0.1';
    });

    // Note: MAKE module handlers are registered by registerMakeHandlers()

    // ═══ CLOUD LICENSE ════════════════════════════════════════════════════════

    ipcMain.handle('check-license-cloud', async () => {
        // 1. Check local file first (fast path)
        const localResult = licenseManager.isLicensed();
        if (localResult.valid) return { valid: true, source: 'local', machineId: localResult.machineId };

        // 2. Fall back to Supabase cloud license
        const { data } = await supabase.from('app_license').select('license_key').limit(1).maybeSingle();
        if (!data?.license_key) return { valid: false, machineId: localResult.machineId };

        const cloudKey = data.license_key;
        const isValid = licenseManager.validateLicense(localResult.machineId, cloudKey);
        if (isValid) {
            // Cache locally so next check is instant
            licenseManager.saveLicense(cloudKey);
        }
        return { valid: isValid, source: 'cloud', machineId: localResult.machineId };
    });

    ipcMain.handle('activate-license-cloud', async (_e, { key }: { key: string }) => {
        const machineId = licenseManager.getMachineId();
        const isValid = licenseManager.validateLicense(machineId, key);
        if (!isValid) return { success: false, error: 'Invalid license key for this machine' };

        // Save to Supabase (upsert — only one row ever)
        const { error } = await supabase.from('app_license').upsert({
            id: 1, // enforce single row
            license_key: key.replace(/[\s-]/g, '').toUpperCase(),
            activated_by: machineId,
            app_version: app.getVersion(),
            activated_at: new Date().toISOString(),
        }, { onConflict: 'id' });
        if (error) return { success: false, error: error.message };

        // Also save locally and bootstrap public configuration
        licenseManager.saveLicense(key);
        bootstrapPublicClientConfig();
        return { success: true };
    });


    // ═══ HRM MODULE ═══════════════════════════════════════════════════════════

    // Employees
    ipcMain.handle('hrm-get-employees', async () => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['read_hrm'] && !session.permissions?.['write_hrm'] && !session.permissions?.['approve_leave'] && !session.permissions?.['view_payroll'] && !['hr', 'hrm'].includes(role)) {
            throw new Error('Unauthorized: HRM access required');
        }
        const { data, error } = await supabase.from('hrm_employees').select('*').order('name');
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('hrm-upsert-employee', async (_e, emp) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        if (emp.id) {
            const { error } = await supabase.from('hrm_employees').update(emp).eq('id', emp.id);
            if (error) throw error;
            await writeAuditLog({
                module: 'HRM',
                action: 'UPDATE',
                entity_type: 'employee',
                entity_id: emp.id,
                description: `Updated employee #${emp.id}`,
                performed_by: actor,
            });
            return { success: true };
        } else {
            const { data, error } = await supabase.from('hrm_employees').insert(emp).select('id').single();
            if (error) throw error;
            await writeAuditLog({
                module: 'HRM',
                action: 'CREATE',
                entity_type: 'employee',
                entity_id: data.id,
                description: `Created employee #${data.id}`,
                performed_by: actor,
            });
            return { success: true, id: data.id };
        }
    });


    ipcMain.handle('get-bill-exchange-count', async (_e, billId) => {
        requireSession();
        const { count, error } = await supabase.from('exchange_orders').select('*', { count: 'exact', head: true }).eq('original_bill_id', billId);
        if (error) throw error;
        return count || 0;
    });

    ipcMain.handle('hrm-delete-employee', async (_e, id) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('hrm_employees').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'DELETE',
            entity_type: 'employee',
            entity_id: id,
            description: `Deleted employee #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // Attendance
    ipcMain.handle('hrm-get-attendance', async (_e, { date }: { date?: string }) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['read_hrm'] && !session.permissions?.['write_hrm'] && !['hr', 'hrm'].includes(role)) {
            throw new Error('Unauthorized: HRM access required');
        }
        let q = supabase.from('hrm_attendance').select('*, employee:employee_id(name)');
        if (date) q = q.eq('date', date);
        const { data, error } = await q.order('date', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('hrm-mark-attendance', async (_e, att) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['write_hrm'] && !['hr', 'hrm'].includes(role)) {
            throw new Error('Unauthorized: HRM write access required');
        }
        const actor = session.fullName || session.username;
        const { error } = await supabase.from('hrm_attendance').upsert({
            employee_id: att.employee_id,
            date: att.date,
            status: att.status,
            check_in: att.check_in || null,
            check_out: att.check_out || null
        }, { onConflict: 'employee_id,date' });
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'ATTENDANCE_MARKED',
            entity_type: 'attendance',
            entity_id: att.employee_id,
            description: `Marked attendance for employee #${att.employee_id} on ${att.date}: ${att.status}`,
            performed_by: actor,
        });
        return { success: true };
    });

    // Leaves
    ipcMain.handle('hrm-get-leaves', async () => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['read_hrm'] && !session.permissions?.['write_hrm'] && !session.permissions?.['approve_leave'] && !['hr', 'hrm'].includes(role)) {
            throw new Error('Unauthorized: HRM access required');
        }
        const { data, error } = await supabase.from('hrm_leaves').select('*, employee:employee_id(name)').order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('hrm-request-leave', async (_e, leave) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const employeeId = Number(leave?.employee_id);
        if (!Number.isInteger(employeeId) || employeeId <= 0 || !leave?.start_date) {
            throw new Error('Valid employee_id and start_date are required');
        }
        const safeLeave = {
            employee_id: employeeId,
            start_date: String(leave.start_date),
            end_date: String(leave?.end_date || leave.start_date),
            type: leave?.type ? String(leave.type).slice(0, 60) : 'Casual',
            reason: leave?.reason ? String(leave.reason).slice(0, 1000) : null,
            status: 'Pending',
        };
        const { data, error } = await supabase.from('hrm_leaves').insert(safeLeave).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'LEAVE_REQUESTED',
            entity_type: 'leave',
            entity_id: data.id,
            description: `Leave requested for employee #${leave.employee_id}`,
            performed_by: actor,
        });
        return { success: true, id: data.id };
    });

    ipcMain.handle('hrm-update-leave-status', async (_e, { id, status }: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { error } = await supabase.from('hrm_leaves').update({ status }).eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'LEAVE_STATUS_UPDATED',
            entity_type: 'leave',
            entity_id: id,
            description: `Leave #${id} status set to ${status}`,
            performed_by: actor,
        });
        return { success: true };
    });

    // Payroll
    ipcMain.handle('hrm-get-payroll', async (_e, { month, year }) => {
        const session = requireSession();
        const role = (session.role || '').toLowerCase().trim();
        if (!isSessionAdminOrSuper(session) && !session.permissions?.['view_payroll'] && !session.permissions?.['hrm_payroll'] && !['hr', 'hrm'].includes(role)) {
            throw new Error('Unauthorized: Admin or Payroll permission required');
        }
        let q = supabase.from('hrm_payroll').select('*, employee:employee_id(name)');
        if (month) q = q.eq('month', month);
        if (year) q = q.eq('year', year);
        const { data, error } = await q.order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('hrm-generate-payroll', async (_e, pr) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const net = (parseFloat(pr.basic_salary) || 0) + (parseFloat(pr.bonus) || 0) - (parseFloat(pr.deductions) || 0);
        const { error } = await supabase.from('hrm_payroll').upsert({
            employee_id: pr.employee_id,
            month: pr.month,
            year: pr.year,
            basic_salary: pr.basic_salary,
            bonus: pr.bonus || 0,
            deductions: pr.deductions || 0,
            net_salary: net,
            status: pr.status || 'Pending',
            payment_date: pr.payment_date || null
        }, { onConflict: 'employee_id,month,year' });
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'PAYROLL_GENERATED',
            entity_type: 'payroll',
            entity_id: pr.employee_id,
            description: `Generated payroll for employee #${pr.employee_id} (${pr.month}/${pr.year}) net: ${net}`,
            performed_by: actor,
        });
        return { success: true };
    });

    ipcMain.handle('hrm-mark-payroll-paid', async (_e, id) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { error } = await supabase.from('hrm_payroll').update({ status: 'Paid', payment_date: new Date().toISOString().split('T')[0] }).eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'PAYROLL_PAID',
            entity_type: 'payroll',
            entity_id: id,
            description: `Marked payroll #${id} as paid`,
            performed_by: actor,
        });
        return { success: true };
    });

    // Holidays
    ipcMain.handle('hrm-get-holidays', async () => {
        requireSession();
        const { data, error } = await supabase.from('hrm_holidays').select('*').order('holiday_date', { ascending: true });
        if (error) throw error;
        return data || [];
    });

    ipcMain.handle('hrm-upsert-holiday', async (_e, item) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const payload: any = {
            holiday_date: item.holiday_date,
            holiday_name: item.holiday_name,
            holiday_type: item.holiday_type || 'Public',
            updated_at: new Date().toISOString()
        };
        if (item.id) {
            const { error } = await supabase.from('hrm_holidays').update(payload).eq('id', item.id);
            if (error) throw error;
            await writeAuditLog({
                module: 'HRM',
                action: 'HOLIDAY_UPDATED',
                entity_type: 'holiday',
                entity_id: item.id,
                description: `Updated holiday #${item.id}: ${item.holiday_name}`,
                performed_by: actor,
            });
            return { success: true };
        } else {
            const { error } = await supabase.from('hrm_holidays').upsert(payload, { onConflict: 'holiday_date' });
            if (error) throw error;
            await writeAuditLog({
                module: 'HRM',
                action: 'HOLIDAY_CREATED',
                entity_type: 'holiday',
                description: `Created/upserted holiday: ${item.holiday_name} (${item.holiday_date})`,
                performed_by: actor,
            });
            return { success: true };
        }
    });

    ipcMain.handle('hrm-delete-holiday', async (_e, id) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('hrm_holidays').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'HRM',
            action: 'DELETE',
            entity_type: 'holiday',
            entity_id: id,
            description: `Deleted holiday #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    // ═══ CRM MODULE ═══════════════════════════════════════════════════════════

    ipcMain.handle('crm-get-customers', async () => {
        requireSession();
        const cached = cache.get('billing_customers');
        if (cached) return cached;

        const { data, error } = await supabase.from('billing_customers').select('*').order('name');
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('crm-upsert-customer', async (_e, cust) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const payload = encryptObject(cust);
        if (payload.id) {
            const { error } = await supabase.from('billing_customers').update(payload).eq('id', payload.id);
            if (error) throw error;
            cache.invalidate('billing_customers');
            await writeAuditLog({
                module: 'CRM',
                action: 'CUSTOMER_UPDATED',
                entity_type: 'billing_customer',
                entity_id: payload.id,
                description: `Updated customer #${payload.id}`,
                performed_by: actor,
            });
            return { success: true };
        } else {
            const { data, error } = await supabase.from('billing_customers').insert(payload).select('id').single();
            if (error) throw error;
            cache.invalidate('billing_customers');
            await writeAuditLog({
                module: 'CRM',
                action: 'CUSTOMER_CREATED',
                entity_type: 'billing_customer',
                entity_id: data.id,
                description: `Created customer #${data.id}`,
                performed_by: actor,
            });
            return { success: true, id: data.id };
        }
    });

    ipcMain.handle('crm-get-tracking-logs', async (_e, { customerId }) => {
        requireSession();
        const { data, error } = await supabase.from('crm_tracking').select('*, user:user_id(full_name)').eq('customer_id', customerId).order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('crm-add-tracking-log', async (_e, log) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        const safeLog = {
            ...log,
            user_id: Number(session.id) || null,
        };
        const { data, error } = await supabase.from('crm_tracking').insert(safeLog).select('id').single();
        if (error) throw error;
        await writeAuditLog({
            module: 'CRM',
            action: 'TRACKING_LOG_ADDED',
            entity_type: 'crm_tracking',
            entity_id: data.id,
            description: `Added tracking log for customer #${log.customer_id}`,
            performed_by: actor,
        });
        return { success: true, id: data.id };
    });

    // ═══ QUOTATION MODULE ══════════════════════════════════════════════════════

    ipcMain.handle('create-quotation', async (_e, payload) => {
        const session = requireSession();
        return await QuotationService.createQuotation(payload, session, writeAuditLog);
    });

    ipcMain.handle('update-quotation', async (_e, payload) => {
        const session = requireSession();
        return await QuotationService.updateQuotation(payload, session, writeAuditLog);
    });

    ipcMain.handle('duplicate-quotation', async (_e, id: number) => {
        const session = requireSession();
        return await QuotationService.duplicateQuotation(id, session, writeAuditLog);
    });

    ipcMain.handle('update-quotation-status', async (_e, payload: { id: number; status: string }) => {
        const session = requireSession();
        return await QuotationService.updateQuotationStatus(payload?.id, payload?.status, session, writeAuditLog);
    });

    ipcMain.handle('get-quotations', async () => {
        const session = requireSession();
        return await QuotationService.listQuotations(session);
    });

    ipcMain.handle('get-quotation', async (_e, id: number) => {
        const session = requireSession();
        return await QuotationService.getQuotationById(id, session);
    });

    ipcMain.handle('quotation-search-catalog', async (_e, query: string) => {
        const session = requireSession();
        return await QuotationService.searchCatalogProducts(query, session);
    });

    ipcMain.handle('quotation-export-pdf', async (_e, payload: { id?: number; quotation?: any }) => {
        const session = requireSession();
        return await QuotationService.exportPdfToFile(payload, session);
    });

    ipcMain.handle('delete-quotation', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const quotationId = Number(id);
        if (!Number.isSafeInteger(quotationId) || quotationId <= 0) {
            throw new Error('Invalid quotation ID.');
        }
        const operatorToken = SessionManager.getOperatorSessionToken();
        if (!operatorToken) throw new Error('Unauthorized: verified operator session required.');
        const { data, error } = await supabase.rpc('erp_delete_quotation_atomic', {
            p_session_token: operatorToken,
            p_id: quotationId,
        });
        if (error) {
            throw new Error(sanitizeUserFacingErrorMessage(error, isSuperadminSession(session), 'Unable to delete quotation.'));
        }
        return data || { success: true, id: quotationId };
    });

    // ═══ PERMISSION LEVELS ════════════════════════════════════════════════════
    const isMissingWorkflowColumnError = (err: any): boolean => {
        if (!err) return false;
        const code = String(err.code || '').trim();
        const msg = String(err.message || '').toLowerCase();
        return (code === '42703' || code === 'PGRST204')
            && (msg.includes('workflow_key') || msg.includes('workflow_step'));
    };

    const sanitizePermissionLevelPayload = (payload: any, isCreate: boolean) => {
        const cleanWorkflowKey = typeof payload?.workflow_key === 'string' && payload.workflow_key.trim()
            ? payload.workflow_key.trim()
            : null;
        const rawStep = payload?.workflow_step;
        const cleanWorkflowStep = rawStep !== undefined && rawStep !== null && rawStep !== ''
            && Number.isFinite(Number(rawStep))
            ? Math.trunc(Number(rawStep))
            : null;

        if (isCreate) {
            const featureName = String(payload?.feature_name || '').trim();
            const featureKey = String(payload?.feature_key || '').trim();
            if (!featureName || !featureKey) {
                throw new Error('Feature name and feature key are required.');
            }
            return {
                feature_name: featureName,
                feature_key: featureKey,
                description: typeof payload?.description === 'string' ? payload.description.trim() : '',
                approver_role: typeof payload?.approver_role === 'string' && payload.approver_role.trim()
                    ? payload.approver_role.trim()
                    : null,
                approver_user_id: payload?.approver_user_id ? Number(payload.approver_user_id) || null : null,
                workflow_key: cleanWorkflowKey,
                workflow_step: cleanWorkflowStep,
                is_active: payload?.is_active !== undefined ? Boolean(payload.is_active) : true,
            };
        }

        const updates: Record<string, any> = { updated_at: new Date().toISOString() };
        if (payload?.feature_name !== undefined) updates.feature_name = String(payload.feature_name || '').trim();
        if (payload?.feature_key !== undefined) updates.feature_key = String(payload.feature_key || '').trim();
        if (payload?.description !== undefined) updates.description = String(payload.description || '').trim();
        if (payload?.approver_role !== undefined) {
            updates.approver_role = typeof payload.approver_role === 'string' && payload.approver_role.trim()
                ? payload.approver_role.trim()
                : null;
        }
        if (payload?.approver_user_id !== undefined) {
            updates.approver_user_id = payload.approver_user_id ? Number(payload.approver_user_id) || null : null;
        }
        if (payload?.workflow_key !== undefined) updates.workflow_key = cleanWorkflowKey;
        if (payload?.workflow_step !== undefined) updates.workflow_step = cleanWorkflowStep;
        if (payload?.is_active !== undefined) updates.is_active = Boolean(payload.is_active);
        return updates;
    };

    ipcMain.handle('get-permission-levels', async () => {
        requireSession();
        let res = await supabase
            .from('permission_levels')
            .select('*, approver:approver_user_id(full_name, username)')
            .order('workflow_key', { ascending: true, nullsFirst: false })
            .order('workflow_step', { ascending: true, nullsFirst: false })
            .order('feature_name');
        if (res.error && isMissingWorkflowColumnError(res.error)) {
            console.warn('[permission-levels] workflow_key/workflow_step missing on target DB; falling back to feature_name sort.');
            res = await supabase
                .from('permission_levels')
                .select('*, approver:approver_user_id(full_name, username)')
                .order('feature_name');
        }
        if (res.error) throw res.error;
        // Map approver to include the user's name and keep workflow keys predictable
        return decryptRows(res.data || []).map((p: any) => ({
            ...p,
            workflow_key: p.workflow_key ?? null,
            workflow_step: p.workflow_step ?? null,
            approver_user_name: p.approver ? (p.approver.full_name || p.approver.username) : null,
        }));
    });

    ipcMain.handle('create-permission-level', async (_e, payload) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const row = sanitizePermissionLevelPayload(payload, true);
        let res = await supabase.from('permission_levels').insert(row).select('id').single();
        if (res.error && isMissingWorkflowColumnError(res.error)) {
            const { workflow_key: _wk, workflow_step: _ws, ...legacyRow } = row;
            res = await supabase.from('permission_levels').insert(legacyRow).select('id').single();
        }
        if (res.error) throw res.error;
        return { success: true, id: res.data.id };
    });

    ipcMain.handle('update-permission-level', async (_e, payload) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const id = Number(payload?.id);
        if (!Number.isInteger(id) || id <= 0) {
            throw new Error('Invalid permission level ID.');
        }
        const updates = sanitizePermissionLevelPayload(payload, false);
        let res = await supabase.from('permission_levels').update(updates).eq('id', id);
        if (res.error && isMissingWorkflowColumnError(res.error)) {
            const { workflow_key: _wk, workflow_step: _ws, ...legacyUpdates } = updates;
            res = await supabase.from('permission_levels').update(legacyUpdates).eq('id', id);
        }
        if (res.error) throw res.error;
        return { success: true };
    });

    ipcMain.handle('delete-permission-level', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Administrator access required.');
        }
        const levelId = Number(id);
        if (!Number.isInteger(levelId) || levelId <= 0) {
            throw new Error('Invalid permission level ID.');
        }
        const { error } = await supabase.from('permission_levels').delete().eq('id', levelId);
        if (error) throw error;
        return { success: true };
    });

    // ═══ AI MARKET ANALYSIS & WEB SCRAPING ════════════════════════════════════
    ipcMain.handle('save-ai-key', (_e, key: string) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            return { success: false, error: 'Unauthorized: Administrator access required.' };
        }
        try {
            saveSupabaseConfig({ geminiKey: typeof key === 'string' ? key.trim() : '' });
            return { success: true };
        } catch (err: any) {
            return { success: false, error: err.message };
        }
    });

    ipcMain.handle('get-ai-key', () => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            return '';
        }
        try {
            return loadConfig().geminiKey || '';
        } catch {
            return '';
        }
    });

    ipcMain.handle('get-competitor-urls', async (_e, productId: number) => {
        requireSession();
        const { data, error } = await supabase.from('product_competitor_urls').select('*').eq('product_id', productId).order('created_at', { ascending: false });
        if (error) throw error;
        return decryptRows(data || []);
    });

    ipcMain.handle('add-competitor-url', async (_e, data) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const { error } = await supabase.from('product_competitor_urls').insert([data]);
        if (error) throw error;
        await writeAuditLog({
            module: 'MarketAnalysis',
            action: 'CREATE',
            entity_type: 'competitor_url',
            description: `Added competitor URL for product #${data.product_id}`,
            performed_by: actor,
        });
        return { success: true };
    });

    ipcMain.handle('delete-competitor-url', async (_e, id: number) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const { error } = await supabase.from('product_competitor_urls').delete().eq('id', id);
        if (error) throw error;
        await writeAuditLog({
            module: 'MarketAnalysis',
            action: 'DELETE',
            entity_type: 'competitor_url',
            entity_id: id,
            description: `Deleted competitor URL #${id}`,
            performed_by: session.fullName || session.username,
        });
        return { success: true };
    });

    ipcMain.handle('get-market-analysis-history', async (_e, productId?: number) => {
        requireSession();
        let q = supabase.from('market_analysis_history').select('*, product:products(item_name)').order('recorded_at', { ascending: false });
        if (productId) q = q.eq('product_id', productId);
        const { data, error } = await q;
        if (error) throw error;
        // Map product name securely from joined data
        return decryptRows(data || []).map((row: any) => ({
            ...row,
            product_name: row.product ? row.product.item_name : 'Unknown Product'
        }));
    });

    ipcMain.handle('run-auto-price-scan', async (_e, productId: number) => {
        const session = requireSession();
        const actor = session.fullName || session.username;
        try {
            // 1. Fetch our product details from the actual DB safely
            const { data: prodData, error: prodErr } = await supabase.from('products').select('*').eq('id', productId).single();
            if (prodErr || !prodData) throw new Error("Could not find source product.");
            
            // It might be encrypted depending on the encryption logic, but products are fully handled by cache generally.
            // Ensure we have plaintext for the AI.
            const ptProduct = decryptObject(prodData);
            const pName = ptProduct.item_name;
            const pGroup = ptProduct.group_id?.toString() || 'General';
            const pDesc = ptProduct.narration || ptProduct.description || 'No description';

            // 2. Fetch configured target URLs
            const { data: urls, error: urlsErr } = await supabase.from('product_competitor_urls').select('*').eq('product_id', productId);
            if (urlsErr || !urls || urls.length === 0) throw new Error("No competitor URLs configured for this product.");

            // 3. Dynamically import the AI Agent to avoid top-level load errors if package missing
            const aiAgent = await import('./ai-agent');

            // 4. Run inferences sequentially to avoid spamming the free tier limits (Rate limiting)
            const results = [];
            for (const urlRecord of urls) {
                try {
                    const analysis = await aiAgent.runMarketAnalysis(
                        urlRecord.url, 
                        pGroup, 
                        pName, 
                        pDesc
                    );

                    // 5. Store result back into Supabase for report rendering
                    const historyRecord = {
                        product_id: productId,
                        competitor_name: urlRecord.competitor_name,
                        competitor_price: analysis.competitor_price,
                        competitor_features: analysis.competitor_features,
                        ai_comparison_insights: analysis.ai_comparison_insights
                    };

                    const { error: insErr } = await supabase.from('market_analysis_history').insert([historyRecord]);
                    if (insErr) console.error("[IPC] Error saving AI history:", insErr);

                    results.push(historyRecord);
                } catch (singleErr: any) {
                    console.error(`[IPC] Failed to analyze ${urlRecord.url}:`, singleErr);
                    // Continue with next URLs even if one fails
                }
            }

            await writeAuditLog({
                module: 'MarketAnalysis',
                action: 'PRICE_SCAN_EXECUTED',
                entity_type: 'product',
                entity_id: productId,
                description: `Executed market price scan for product #${productId} (${results.length} URLs scanned)`,
                performed_by: actor,
            });

            return { success: true, count: results.length };

        } catch (err: any) {
            console.error('[IPC] run-auto-price-scan completely failed:', err);
            return { success: false, error: err.message };
        }
    });



    ipcMain.handle('verify-bill-payment', async (_e, { paymentRef, status }: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        // Special handler for external automation software to verify payments
        const { error } = await supabase.from('bills').update({ payment_status: status }).eq('payment_ref', paymentRef);
        if (error) throw error;
        await writeAuditLog({
            module: 'Billing',
            action: 'PAYMENT_VERIFIED',
            entity_type: 'bill_payment',
            description: `Verified payment ${paymentRef} -> ${status}`,
            performed_by: actor,
        });
        return { success: true };
    });

    // ═══ NATIVE WINDOW CONTROLS ═══════════════════════════════════════════════════
    ipcMain.handle('set-theme', (event, theme: string) => {
        // Theme only affects this renderer's native titlebar and is also used
        // on the unauthenticated login/setup screens.
        if (theme !== 'dark' && theme !== 'light') return;
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!win) return;

        // setTitleBarOverlay is only available on Windows with titleBarOverlay enabled.
        // On macOS (hiddenInset style) this method does not exist — guard it.
        if (process.platform === 'win32' && typeof (win as any).setTitleBarOverlay === 'function') {
            try {
                if (theme === 'dark') {
                    win.setTitleBarOverlay({ color: '#141414', symbolColor: '#f5f5f5', height: 64 });
                } else {
                    win.setTitleBarOverlay({ color: '#c0c0c0', symbolColor: '#111111', height: 64 });
                }
            } catch {
                // Silently ignore — some older Electron builds may not support this
            }
        }
    });

    // ═══ PAYMENT METHODS ══════════════════════════════════════════════════════
    ipcMain.handle('get-payment-methods', async () => {
        requireSession();
        try {
            const { data, error } = await supabase
                .from('payment_methods')
                .select('*')
                .order('name');
            if (error) {
                // Table may not exist yet — return sensible defaults
                console.warn('[payment-methods] Table not found, returning defaults:', error.message);
                return [
                    { id: 1, name: 'Cash', provider: 'Cash', type: 'manual', is_active: true },
                    { id: 2, name: 'bKash', provider: 'bKash', type: 'automated', is_active: true },
                    { id: 3, name: 'Card', provider: 'Card', type: 'manual', is_active: true },
                ];
            }
            return data || [];
        } catch (e: any) {
            console.error('[payment-methods] Error:', e.message);
            return [
                { id: 1, name: 'Cash', provider: 'Cash', type: 'manual', is_active: true },
                { id: 2, name: 'bKash', provider: 'bKash', type: 'automated', is_active: true },
                { id: 3, name: 'Card', provider: 'Card', type: 'manual', is_active: true },
            ];
        }
    });

    ipcMain.handle('create-payment-method', async (_e, method: any) => {
        try {
            const session = requireSession();
            if (!isSessionAdminOrSuper(session)) {
                return { success: false, error: 'Unauthorized: Administrator access required.' };
            }
            const { data, error } = await supabase
                .from('payment_methods')
                .insert({ name: method.name, provider: method.provider, type: method.type, is_active: method.is_active ?? true })
                .select('id')
                .single();
            if (error) throw error;
            return { success: true, id: data.id };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('delete-payment-method', async (_e, id: number) => {
        try {
            const session = requireSession();
            if (!isSessionAdminOrSuper(session)) {
                return { success: false, error: 'Unauthorized: Administrator access required.' };
            }
            const { error } = await supabase.from('payment_methods').delete().eq('id', id);
            if (error) throw error;
            return { success: true };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('update-payment-method', async (_e, method: any) => {
        try {
            const session = requireSession();
            if (!isSessionAdminOrSuper(session)) {
                return { success: false, error: 'Unauthorized: Administrator access required.' };
            }
            const { error } = await supabase.from('payment_methods').update({
                name: method.name, provider: method.provider, type: method.type, is_active: method.is_active
            }).eq('id', method.id);
            if (error) throw error;
            return { success: true };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    // ═══ LICENSE KEY GENERATOR (Superadmin only) ══════════════════════════════
    // Signs V2 keys with a developer key from the local protected key store.
    // The private key never enters the renderer or the application package.
    ipcMain.handle('generate-license-key', async (_e, { machineId }: { machineId: string }) => {
        // Security gate: only verified superadmin session in Main Process may generate keys
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            return { success: false, error: 'Unauthorized: superadmin access required' };
        }
        try {
            return { success: true, key: generateLicenseForMachine(machineId) };
        } catch (error: any) {
            return { success: false, error: error?.message || 'License generation failed.' };
        }
    });


    // ═══ PURCHASE REQUISITIONS ═══════════════════════════════════════════════════
    ipcMain.handle('get-purchase-requisitions', async (_e, filters?: any) => {
        requireSession();
        try {
            let query = supabase
                .from('purchase_requisitions')
                .select('*')
                .is('deleted_at', null)
                .order('created_at', { ascending: false });

            if (filters?.status) {
                query = query.eq('status', filters.status);
            }
            if (filters?.approvalStatus) {
                query = query.eq('approval_status', filters.approvalStatus);
            }
            if (filters?.limit) {
                query = query.limit(filters.limit);
            }
            if (filters?.offset) {
                query = query.range(filters.offset, filters.offset + (filters.limit || 50) - 1);
            }

            const { data, error } = await query;
            if (error) throw error;

            const requisitions = data || [];
            const requisitionIds = requisitions.map((req: any) => req.id);
            if (requisitionIds.length === 0) return requisitions;

            const { data: itemsData } = await supabase
                .from('purchase_requisition_items')
                .select('id, requisition_id, product_id, quantity, quantity_unit, remarks, line_no, purchased_quantity')
                .in('requisition_id', requisitionIds)
                .order('line_no', { ascending: true });

            const productIds = [...new Set((itemsData || []).map((item: any) => item.product_id).filter(Boolean))];
            const { data: productsData } = productIds.length
                ? await supabase
                    .from('products')
                    .select('id, name, sku, unit:units(name,symbol)')
                    .in('id', productIds)
                : { data: [] as any[] };

            const productMap = new Map((productsData || []).map((product: any) => [String(product.id), product]));
            const groupedItems = new Map<string, any[]>();

            (itemsData || []).forEach((item: any) => {
                const product = productMap.get(String(item.product_id));
                const productUnit = product?.unit?.symbol || product?.unit?.name || item.quantity_unit;
                const lineItem = {
                    ...item,
                    quantity_unit: productUnit,
                    product_name: product?.name || 'Unknown Product',
                    product_code: product?.sku || '',
                };
                if (!groupedItems.has(item.requisition_id)) groupedItems.set(item.requisition_id, []);
                groupedItems.get(item.requisition_id)!.push(lineItem);
            });

            return requisitions.map((req: any) => {
                const items = groupedItems.get(req.id) || [];
                return {
                    ...req,
                    quantity_unit: items[0]?.quantity_unit || req.quantity_unit,
                    items,
                    item_count: items.length,
                    product_name: items[0]?.product_name || req.product_name || 'Unknown',
                };
            });
        } catch (e: any) {
            console.error('[purchase-requisitions] Error:', e.message);
            return [];
        }
    });

    ipcMain.handle('get-purchase-requisition-by-id', async (_e, id: string) => {
        requireSession();
        try {
            const { data, error } = await supabase
                .from('purchase_requisitions')
                .select('*')
                .eq('id', id)
                .single();
            if (error) throw error;

            const { data: itemsData } = await supabase
                .from('purchase_requisition_items')
                .select('id, requisition_id, product_id, quantity, quantity_unit, remarks, line_no, purchased_quantity')
                .eq('requisition_id', id)
                .order('line_no', { ascending: true });

            const productIds = [...new Set((itemsData || []).map((item: any) => item.product_id).filter(Boolean))];
            const { data: productsData } = productIds.length
                ? await supabase
                    .from('products')
                    .select('id, name, sku, unit:units(name,symbol)')
                    .in('id', productIds)
                : { data: [] as any[] };

            const productMap = new Map((productsData || []).map((product: any) => [String(product.id), product]));
            const items = (itemsData || []).map((item: any) => ({
                ...item,
                quantity_unit: productMap.get(String(item.product_id))?.unit?.symbol || productMap.get(String(item.product_id))?.unit?.name || item.quantity_unit,
                product_name: productMap.get(String(item.product_id))?.name || 'Unknown Product',
                product_code: productMap.get(String(item.product_id))?.sku || '',
            }));

            return {
                ...data,
                quantity_unit: items[0]?.quantity_unit || data.quantity_unit,
                items,
                item_count: items.length,
                product_name: items[0]?.product_name || data.product_name || 'Unknown',
            };
        } catch (e: any) {
            console.error('[purchase-requisition-detail] Error:', e.message);
            return null;
        }
    });

    async function recordPurchaseRequisitionHistory(params: {
        requisitionId: string;
        fromStatus?: string | null;
        toStatus: string;
        action: string;
        remarks?: string | null;
        oldValue?: any;
        newValue?: any;
        performedByName?: string;
    }) {
        const session = requireSession();
        const performedByName = session.fullName || session.username;
        await supabase.from('purchase_requisition_status_history').insert({
            requisition_id: params.requisitionId,
            from_status: params.fromStatus || null,
            to_status: params.toStatus,
            action: params.action,
            remarks: params.remarks || null,
            old_value: params.oldValue || null,
            new_value: params.newValue || null,
            performed_by: Number(session.id) || null,
            performed_by_name: performedByName,
        });

        await writeAuditLog({
            module: 'Procurement',
            action: params.action,
            entity_type: 'purchase_requisition',
            entity_id: params.requisitionId,
            description: `${params.action} -> ${params.toStatus}`,
            old_value: params.oldValue,
            new_value: params.newValue,
            performed_by: performedByName,
        });
    }

    async function notifyProcurementWorkflow(title: string, message: string) {
        await supabase.from('notifications').insert({
            title,
            message,
            sender_id: null,
            recipient_id: null,
            action_path: '/masters/purchase-requisitions',
            action_label: 'Open purchase requisitions',
            metadata: { type: 'purchase_requisition' },
        });
    }

    ipcMain.handle('get-purchase-requisition-history', async (_e, requisitionId: string) => {
        requireSession();
        const { data, error } = await supabase
            .from('purchase_requisition_status_history')
            .select('*')
            .eq('requisition_id', requisitionId)
            .order('performed_at', { ascending: false });
        if (error) throw error;
        return data || [];
    });

    ipcMain.handle('create-purchase-requisition', async (_e, input: any) => {
        const session = requireSession();
        try {
            const userName = session.fullName || session.username;
            const companyId = Number(input?.companyId || 1);
            const rawItems = Array.isArray(input?.items) ? input.items : [];
            const normalizedItems = rawItems
                .map((item: any, index: number) => ({
                    lineNo: Number(item.lineNo || index + 1),
                    productId: Number(item.productId ?? item.product_id),
                    quantity: Number(item.quantity),
                    quantityUnit: item.quantityUnit || item.quantity_unit || 'piece',
                    remarks: item.remarks || '',
                }))
                .filter((item: any) => Number.isFinite(item.productId) && item.productId > 0 && Number.isFinite(item.quantity) && item.quantity > 0);

            if (normalizedItems.length === 0 && input?.productId) {
                normalizedItems.push({
                    lineNo: 1,
                    productId: Number(input.productId),
                    quantity: Number(input.quantity || 1),
                    quantityUnit: input.quantityUnit || 'piece',
                    remarks: input.remarks || '',
                });
            }

            if (normalizedItems.length === 0) {
                throw new Error('At least one requisition item is required.');
            }

            const normalizedProductIds = [...new Set(normalizedItems.map((item: any) => item.productId))];
            const { data: unitProducts } = await supabase
                .from('products')
                .select('id, unit:units(name,symbol)')
                .in('id', normalizedProductIds);
            const productUnitMap = new Map((unitProducts || []).map((product: any) => [
                Number(product.id),
                product.unit?.symbol || product.unit?.name || 'piece'
            ]));
            normalizedItems.forEach((item: any) => {
                item.quantityUnit = productUnitMap.get(Number(item.productId)) || item.quantityUnit || 'piece';
            });

            const primaryItem = normalizedItems[0];
            
            const { data, error } = await supabase
                .from('purchase_requisitions')
                .insert({
                    product_id: primaryItem.productId,
                    quantity: primaryItem.quantity,
                    quantity_unit: primaryItem.quantityUnit,
                    priority_level: input.priorityLevel,
                    status: 'DRAFT',
                    approval_status: 'PENDING',
                    audit_status: 'PENDING',
                    director_status: 'PENDING',
                    requisition_date: new Date().toISOString(),
                    required_delivery_date: input.requiredDeliveryDate,
                    remarks: input.remarks || primaryItem.remarks || '',
                    company_id: Number.isFinite(companyId) ? companyId : 1,
                    created_by: Number(session.id) || null,
                })
                .select('*')
                .single();
            
            if (error) throw error;

            const { error: itemsError } = await supabase.from('purchase_requisition_items').insert(
                normalizedItems.map((item: any) => ({
                    requisition_id: data.id,
                    product_id: item.productId,
                    quantity: item.quantity,
                    quantity_unit: item.quantityUnit,
                    remarks: item.remarks || null,
                    line_no: item.lineNo,
                    company_id: Number.isFinite(companyId) ? companyId : 1,
                }))
            );

            if (itemsError) {
                await supabase.from('purchase_requisitions').delete().eq('id', data.id);
                throw itemsError;
            }

            await recordPurchaseRequisitionHistory({
                requisitionId: data.id,
                fromStatus: null,
                toStatus: 'DRAFT',
                action: 'REQUISITION_CREATED',
                remarks: input.remarks,
                newValue: { ...data, items: normalizedItems },
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Purchase requisition created', `REQ ${data.requisition_number} was created for approval.`);
            return { success: true, data };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[create-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('update-purchase-requisition', async (_e, id: string, updates: any) => {
        const session = requireSession();
        try {
            const userName = session.fullName || session.username;
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            if (!before) throw new Error('Requisition not found.');
            if (['PURCHASED', 'RECEIVED', 'COMPLETED'].includes(before.status)) {
                throw new Error('Purchased or stocked requisitions cannot be altered.');
            }

            const rawItems = Array.isArray(updates?.items) ? updates.items : [];
            const normalizedItems = rawItems
                .map((item: any, index: number) => ({
                    lineNo: Number(item.lineNo || index + 1),
                    productId: Number(item.productId ?? item.product_id),
                    quantity: Number(item.quantity),
                    quantityUnit: item.quantityUnit || item.quantity_unit || 'piece',
                    remarks: item.remarks || '',
                }))
                .filter((item: any) => Number.isFinite(item.productId) && item.productId > 0 && Number.isFinite(item.quantity) && item.quantity > 0);

            const primaryItem = normalizedItems[0] || {
                productId: Number(updates.productId || before.product_id),
                quantity: Number(updates.quantity || before.quantity),
                quantityUnit: updates.quantityUnit || before.quantity_unit,
            };
            
            const { error } = await supabase
                .from('purchase_requisitions')
                .update({
                    product_id: primaryItem.productId,
                    quantity: primaryItem.quantity,
                    quantity_unit: primaryItem.quantityUnit,
                    priority_level: updates.priorityLevel || before.priority_level,
                    required_delivery_date: updates.requiredDeliveryDate || before.required_delivery_date,
                    remarks: updates.remarks ?? before.remarks,
                    updated_at: new Date().toISOString(),
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id);
            
            if (error) throw error;

            if (normalizedItems.length > 0) {
                const { error: deleteItemsError } = await supabase
                    .from('purchase_requisition_items')
                    .delete()
                    .eq('requisition_id', id);
                if (deleteItemsError) throw deleteItemsError;

                const { error: insertItemsError } = await supabase
                    .from('purchase_requisition_items')
                    .insert(normalizedItems.map((item: any) => ({
                        requisition_id: id,
                        line_no: item.lineNo,
                        product_id: item.productId,
                        quantity: item.quantity,
                        quantity_unit: item.quantityUnit,
                        remarks: item.remarks,
                    })));
                if (insertItemsError) throw insertItemsError;
            }

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'DRAFT',
                toStatus: after?.status || 'DRAFT',
                action: 'REQUISITION_UPDATED',
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[update-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('approve-purchase-requisition', async (_e, id: string, _status: string, notes: string) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const isStoreHead = session.role === 'Store Head' || session.role === 'store_head';
        const hasPerm = !!session.permissions?.['approve_purchase_requisition'] || !!session.permissions?.['store_head_approve'];
        if (!isAdmin && !isStoreHead && !hasPerm) {
            throw new Error('Unauthorized: Admin or Store Head access required');
        }
        try {
            const userName = session.fullName || session.username;
            const approvalDate = new Date().toISOString();
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            
            const { error } = await supabase
                .from('purchase_requisitions')
                .update({
                    approval_status: 'APPROVED',
                    status: 'PENDING_ESTIMATE',
                    approval_date: approvalDate,
                    approved_by: Number(session.id) || null,
                    store_head_notes: notes || '',
                    updated_at: approvalDate,
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id)
                .eq('status', 'DRAFT');
            
            if (error) throw error;
            
            // Record approval in audit table
            await supabase
                .from('purchase_requisition_approvals')
                .insert({
                    requisition_id: id,
                    approval_level: 1,
                    approver_id: Number(session.id) || null,
                    status: 'APPROVED',
                    remarks: notes,
                });

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'DRAFT',
                toStatus: 'PENDING_ESTIMATE',
                action: 'STORE_HEAD_APPROVED',
                remarks: notes,
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Purchase requisition approved', `REQ ${after?.requisition_number || id} was approved by Store Head.`);
            
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[approve-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('submit-purchase-estimates', async (_e, id: string, quotes: any[]) => {
        const session = requireSession();
        try {
            const userName = session.fullName || session.username;
            const db = supabase;
            const { data: before } = await db.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();

            if (!before || before.status !== 'PENDING_ESTIMATE') {
                throw new Error('Requisition is not in PENDING_ESTIMATE state.');
            }

            // Fetch line items for quantity lookup
            const { data: reqItems } = await db
                .from('purchase_requisition_items')
                .select('product_id, quantity')
                .eq('requisition_id', id);
            const itemQtyMap = new Map<string, number>();
            (reqItems || []).forEach((it: any) => {
                if (it.product_id) itemQtyMap.set(String(it.product_id), Number(it.quantity) || 1);
            });
            // Fallback for single-product requisitions
            if (itemQtyMap.size === 0 && before.product_id && before.quantity) {
                itemQtyMap.set(String(before.product_id), Number(before.quantity) || 1);
            }

            const normalizedQuotes = (quotes || [])
                .map((q: any) => ({
                    supplierId: q.supplierId ? Number(q.supplierId) : null,
                    productId: q.productId ? Number(q.productId) : null,
                    unitPrice: Number(q.estimatedPrice),    // estimatedPrice field = per-unit price entered by user
                    remarks: q.remarks || '',
                }))
                .filter((q: any) => q.supplierId && Number.isFinite(q.unitPrice) && q.unitPrice > 0);

            if (normalizedQuotes.length === 0) {
                throw new Error('At least one valid supplier quote is required.');
            }

            // Insert quotes
            for (const q of normalizedQuotes) {
                const qty = q.productId ? (itemQtyMap.get(String(q.productId)) || 1) : 1;
                const totalPrice = q.unitPrice * qty;
                await db.from('purchase_requisition_quotes').insert({
                    requisition_id: id,
                    supplier_ledger_id: q.supplierId,
                    product_id: q.productId || null,
                    unit_price: q.unitPrice,
                    estimated_price: totalPrice,   // total = unit × qty
                    remarks: q.remarks || ''
                });
            }

            // Generate unique PO number PO-YYYYMMDD-XXXX
            const todayStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
            const prefix = `PO-${todayStr}-`;
            let poNumber = '';
            try {
                const { data: existingPOs } = await db
                    .from('purchase_requisitions')
                    .select('purchase_order_number')
                    .like('purchase_order_number', `${prefix}%`);
                const nextSeq = (existingPOs || []).length + 1;
                poNumber = `${prefix}${String(nextSeq).padStart(4, '0')}`;
            } catch (poErr) {
                console.error('[submit-purchase-estimates] Error generating PO number:', poErr);
            }

            const updatePayload: any = { 
                status: 'PENDING_AUDIT', 
                updated_at: new Date().toISOString() 
            };
            if (poNumber) {
                updatePayload.purchase_order_number = poNumber;
            }

            const { error } = await db
                .from('purchase_requisitions')
                .update(updatePayload)
                .eq('id', id);

            if (error) throw error;

            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: 'PENDING_ESTIMATE',
                toStatus: 'PENDING_AUDIT',
                action: 'ESTIMATES_SUBMITTED',
                remarks: `Submitted ${normalizedQuotes.length} quotes. Generated PO Number: ${poNumber || 'N/A'}.`,
                oldValue: before,
                newValue: { ...before, status: 'PENDING_AUDIT', purchase_order_number: poNumber || null },
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Estimates Submitted', `Quotes submitted and PO generated for REQ ${before.requisition_number}.`);
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[submit-purchase-estimates] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('get-purchase-requisition-quotes', async (_e, id: string) => {
        requireSession();
        const db = supabase;
        const { data, error } = await db
            .from('purchase_requisition_quotes')
            .select('*, supplier:ledgers(id,name,notes,contact_person,contact_number), product:products(id,name)')
            .eq('requisition_id', id)
            .order('created_at', { ascending: true });
        if (error) {
            if (isMissingSchemaError(error)) return [];
            throw toError(error, 'Failed to fetch purchase requisition quotes.');
        }
        
        // Decrypt nested supplier ledger names
        const decryptedData = (data || []).map((quote: any) => {
            const decQuote = decryptObject(quote);
            if (decQuote.supplier) {
                decQuote.supplier = decryptObject(decQuote.supplier);
                decQuote.supplier.store_name = parseLedgerMetadataFromNotes(decQuote.supplier.notes).store_name;
            }
            if (decQuote.product) {
                decQuote.product = decryptObject(decQuote.product);
            }
            return decQuote;
        });
        return decryptedData;
    });

    ipcMain.handle('get-product-purchase-history', async (_e, productId: number) => {
        requireSession();
        // Fetch from purchase_bill_items joined with purchase_bills and supplier ledgers
        const { data, error } = await supabase
            .from('purchase_bill_items')
            .select('rate, amount, qty, purchase_bill:purchase_bills(bill_date, supplier:ledgers(name))')
            .eq('product_id', productId)
            .order('id', { ascending: false })
            .limit(5);
        if (error) throw error;
        return data || [];
    });

    ipcMain.handle('audit-review-purchase-requisition', async (_e, id: string, status: 'APPROVED' | 'REJECTED', notes: string) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const isAuditor = session.role === 'Auditor' || session.role === 'auditor';
        const hasPerm = !!session.permissions?.['audit_purchase_requisition'] || !!session.permissions?.['audit_review'];
        if (!isAdmin && !isAuditor && !hasPerm) {
            throw new Error('Unauthorized: Admin or Auditor access required');
        }
        try {
            const userName = session.fullName || session.username;
            const reviewedAt = new Date().toISOString();
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();

            const { error } = await supabase
                .from('purchase_requisitions')
                .update({
                    audit_status: status,
                    status: status === 'APPROVED' ? 'PENDING_DIRECTOR' : 'REJECTED',
                    audit_notes: notes || '',
                    audit_reviewed_at: reviewedAt,
                    audit_reviewed_by_name: userName,
                    updated_at: reviewedAt,
                    updated_by: Number(session.id) || null,
                    director_status: status === 'APPROVED' ? 'PENDING' : 'REJECTED',
                })
                .eq('id', id)
                .eq('status', 'PENDING_AUDIT');

            if (error) throw error;

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'PENDING_AUDIT',
                toStatus: status === 'APPROVED' ? 'PENDING_DIRECTOR' : 'REJECTED',
                action: 'AUDIT_REVIEWED',
                remarks: notes,
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow(
                status === 'APPROVED' ? 'Audit approved requisition' : 'Audit rejected requisition',
                `REQ ${after?.requisition_number || id} audit review: ${status}.`
            );
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[audit-review-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('director-review-purchase-requisition', async (_e, id: string, status: 'APPROVED' | 'REJECTED', notes: string) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const isDirector = session.role === 'Director' || session.role === 'director';
        const hasPerm = !!session.permissions?.['director_approve_purchase_requisition'] || !!session.permissions?.['director_review'];
        if (!isAdmin && !isDirector && !hasPerm) {
            throw new Error('Unauthorized: Admin or Director access required');
        }
        try {
            const userName = session.fullName || session.username;
            const reviewedAt = new Date().toISOString();
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();

            const { error } = await supabase
                .from('purchase_requisitions')
                .update({
                    director_status: status,
                    status: status === 'APPROVED' ? 'APPROVED' : 'REJECTED',
                    director_notes: notes || '',
                    director_reviewed_at: reviewedAt,
                    director_reviewed_by_name: userName,
                    updated_at: reviewedAt,
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id)
                .eq('status', 'PENDING_DIRECTOR');

            if (error) throw error;

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'PENDING_DIRECTOR',
                toStatus: status === 'APPROVED' ? 'APPROVED' : 'REJECTED',
                action: 'DIRECTOR_REVIEWED',
                remarks: notes,
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow(
                status === 'APPROVED' ? 'Director approved requisition' : 'Director rejected requisition',
                `REQ ${after?.requisition_number || id} director review: ${status}.`
            );
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[director-review-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('purchase-purchase-requisition', async (_e, id: string, payload: any) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const hasPerm = !!session.permissions?.['purchase_requisition'] || !!session.permissions?.['can_purchase_requisition'];
        if (!isAdmin && !hasPerm) {
            throw new Error('Unauthorized: Admin or Purchase access required');
        }
        try {
            const userName = session.fullName || session.username;
            const purchaseDate = new Date().toISOString();
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();

            if (!before) throw new Error('Requisition not found.');
            if (before.status !== 'APPROVED') {
                throw new Error('Requisition must be APPROVED before purchase.');
            }
            
            const { error } = await supabase
                .from('purchase_requisitions')
                .update({
                    status: 'PURCHASED',
                    warehouse_location: payload.warehouseLocation || null,
                    supplier_ledger_id: payload.supplierId,
                    purchase_invoice_id: payload.purchaseInvoiceId || null,
                    purchased_quantity: payload.purchasedQuantity || before.quantity,
                    purchase_remarks: payload.purchaseRemarks || null,
                    purchase_date: purchaseDate,
                    purchased_by: Number(session.id) || null,
                    updated_at: purchaseDate,
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id)
                .eq('status', 'APPROVED');
            
            if (error) throw error;

            if (payload.purchasedQuantities) {
                for (const [itemId, qty] of Object.entries(payload.purchasedQuantities)) {
                    if (itemId === id) continue; // Skip legacy matching ID
                    const { error: itemUpdateErr } = await supabase
                        .from('purchase_requisition_items')
                        .update({ purchased_quantity: Number(qty) })
                        .eq('id', itemId)
                        .eq('requisition_id', id);
                    if (itemUpdateErr) {
                        console.error(`[purchase-purchase-requisition] Error updating item ${itemId}:`, itemUpdateErr.message);
                    }
                }
            }

            const { data: reqItems } = await supabase
                .from('purchase_requisition_items')
                .select('product_id')
                .eq('requisition_id', id);
            const productIds = (reqItems && reqItems.length > 0)
                ? reqItems.map((item: any) => Number(item.product_id)).filter(Boolean)
                : [Number(before.product_id)].filter(Boolean);
            const batchCode = payload.purchaseInvoiceId || before.requisition_number || String(id).slice(0, 8);
            for (const productId of productIds) {
                const { data: productRow } = await supabase
                    .from('products')
                    .select('stock_group_id, sku')
                    .eq('id', productId)
                    .maybeSingle();
                const generated = productRow?.sku
                    ? null
                    : await generateProductCode({ originType: 'LOCAL' }, productRow?.stock_group_id || null);
                if (generated) {
                    await supabase
                        .from('products')
                        .update({ sku: generated.code })
                        .eq('id', productId);
                }
            }

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'APPROVED',
                toStatus: 'PURCHASED',
                action: 'PURCHASE_RECORDED',
                remarks: payload.warehouseLocation,
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Purchase recorded', `REQ ${after?.requisition_number || id} has been marked purchased.`);
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[purchase-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('receive-purchase-requisition', async (_e, id: string) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const roleLower = (session.role || '').toLowerCase().trim();
        const isStoreOrPurchase = roleLower === 'store head' || roleLower === 'store_head' || roleLower === 'purchase';
        const hasPerm = !!session.permissions?.['receive_purchase_requisition'] || !!session.permissions?.['manage_purchase_requisitions'];
        if (!isAdmin && !isStoreOrPurchase && !hasPerm) {
            throw new Error('Unauthorized: Admin or Store Head access required');
        }
        try {
            const userName = session.fullName || session.username;
            const receivedDate = new Date().toISOString();
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            
            const { data: transitioned, error } = await supabase
                .from('purchase_requisitions')
                .update({
                    status: 'RECEIVED',
                    received_date: receivedDate,
                    updated_at: receivedDate,
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id)
                .eq('status', 'PURCHASED')
                .select('id')
                .maybeSingle();
            
            if (error) throw error;
            if (!transitioned) {
                return { success: false, error: 'Requisition is not in PURCHASED status or was already received.' };
            }
            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'PURCHASED',
                toStatus: 'RECEIVED',
                action: 'GOODS_RECEIVED',
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Goods received', `REQ ${after?.requisition_number || id} goods were received.`);
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[receive-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('complete-purchase-requisition', async (_e, id: string) => {
        const session = requireSession();
        const isAdmin = isSessionAdminOrSuper(session);
        const roleLower = (session.role || '').toLowerCase().trim();
        const isStoreOrPurchase = roleLower === 'store head' || roleLower === 'store_head' || roleLower === 'purchase';
        const hasPerm = !!session.permissions?.['complete_purchase_requisition'] || !!session.permissions?.['receive_purchase_requisition'] || !!session.permissions?.['manage_purchase_requisitions'];
        if (!isAdmin && !isStoreOrPurchase && !hasPerm) {
            throw new Error('Unauthorized: Admin or Store Head access required');
        }
        try {
            const userName = session.fullName || session.username;
            const completedDate = new Date().toISOString();
            
            // Fetch the requisition and all line items so multi-line requisitions stock every product.
            const { data: requisition, error: fetchError } = await supabase
                .from('purchase_requisitions')
                .select('id, product_id, quantity, requisition_number, status, purchased_quantity, supplier_ledger_id')
                .eq('id', id)
                .single();
            
            if (fetchError) throw fetchError;
            if (requisition.status !== 'RECEIVED') {
                throw new Error('Requisition must be RECEIVED before completion.');
            }

            const { data: itemsData, error: itemsError } = await supabase
                .from('purchase_requisition_items')
                .select('product_id, quantity, purchased_quantity')
                .eq('requisition_id', id);

            if (itemsError) throw itemsError;

            const stockItems = (itemsData && itemsData.length > 0)
                ? itemsData.map((item: any) => ({
                    product_id: item.product_id,
                    quantity: item.purchased_quantity !== null && item.purchased_quantity !== undefined
                        ? item.purchased_quantity
                        : item.quantity
                }))
                : [{
                    product_id: requisition.product_id,
                    quantity: requisition.purchased_quantity !== null && requisition.purchased_quantity !== undefined
                        ? requisition.purchased_quantity
                        : requisition.quantity
                }];

            const { data: receiptDamageRows, error: damageError } = await supabase
                .from('damaged_goods')
                .select('product_id, quantity, status')
                .eq('source_requisition_id', id)
                .eq('source_type', 'PURCHASE_RECEIPT')
                .in('status', ['DAMAGED', 'IN_REPAIR']);
            if (damageError) throw damageError;

            const receiptDamageByProduct = new Map<string, number>();
            (receiptDamageRows || []).forEach((row: any) => {
                const productId = String(row.product_id || '');
                if (productId) {
                    receiptDamageByProduct.set(productId, (receiptDamageByProduct.get(productId) || 0) + Number(row.quantity || 0));
                }
            });
            
            // Atomically claim the RECEIVED -> COMPLETED transition before incrementing inventory.
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            const { data: transitioned, error: updateError } = await supabase
                .from('purchase_requisitions')
                .update({
                    status: 'COMPLETED',
                    completed_date: completedDate,
                    updated_at: completedDate,
                    updated_by: Number(session.id) || null,
                })
                .eq('id', id)
                .eq('status', 'RECEIVED')
                .select('id')
                .maybeSingle();
            
            if (updateError) throw updateError;
            if (!transitioned) {
                return { success: false, error: 'Requisition is not in RECEIVED status or was already completed.' };
            }
            
            let addedQuantity = 0;
            for (const item of stockItems) {
                const productId = item.product_id ? String(item.product_id) : '';
                const itemQty = Number(item.quantity) || 0;
                if (!productId || itemQty <= 0) continue;
                const damagedQty = receiptDamageByProduct.get(productId) || 0;
                const usableQty = Math.max(itemQty - damagedQty, 0);
                if (usableQty <= 0) continue;

                const { data: product, error: productError } = await supabase
                    .from('products')
                    .select('quantity')
                    .eq('id', productId)
                    .single();

                if (!productError && product !== null) {
                    const newStock = (Number(product?.quantity) || 0) + usableQty;

                    // Look up the quote unit price for this product and selected supplier
                    let finalUnitPrice: number | null = null;
                    if (requisition.supplier_ledger_id) {
                        const { data: quoteRow } = await supabase
                            .from('purchase_requisition_quotes')
                            .select('unit_price')
                            .eq('requisition_id', id)
                            .eq('supplier_ledger_id', requisition.supplier_ledger_id)
                            .eq('product_id', productId)
                            .maybeSingle();
                        if (quoteRow?.unit_price) {
                            finalUnitPrice = Number(quoteRow.unit_price);
                        }
                    }

                    // Fallback to any quote for this product if no supplier-specific quote matches
                    if (!finalUnitPrice) {
                        const { data: fallbackQuote } = await supabase
                            .from('purchase_requisition_quotes')
                            .select('unit_price')
                            .eq('requisition_id', id)
                            .eq('product_id', productId)
                            .limit(1)
                            .maybeSingle();
                        if (fallbackQuote?.unit_price) {
                            finalUnitPrice = Number(fallbackQuote.unit_price);
                        }
                    }

                    const updateFields: any = { quantity: newStock };
                    if (finalUnitPrice && finalUnitPrice > 0) {
                        updateFields.purchase_price = finalUnitPrice;
                    }

                    const { error: stockError } = await supabase
                        .from('products')
                        .update(updateFields)
                        .eq('id', productId);
                    if (stockError) console.error('[complete-requisition] Stock update failed:', stockError.message);
                    else addedQuantity += usableQty;
                } else if (productError) {
                    console.error('[complete-requisition] Could not fetch product for stock update:', productError.message);
                }
            }

            const { data: after } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'RECEIVED',
                toStatus: 'COMPLETED',
                action: 'REQUISITION_COMPLETED',
                remarks: `Added stock across ${stockItems.length} line item(s): ${addedQuantity}`,
                oldValue: before,
                newValue: after,
                performedByName: userName,
            });
            await notifyProcurementWorkflow('Goods stocked', `REQ ${requisition.requisition_number || id} was completed and stock updated.`);
            
            return { success: true, addedQuantity };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[complete-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('delete-purchase-requisition', async (_e, id: string) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        try {
            const userName = session.fullName || session.username;
            const { data: before } = await supabase.from('purchase_requisitions').select('*').eq('id', id).maybeSingle();
            const { error } = await supabase
                .from('purchase_requisitions')
                .update({ deleted_at: new Date().toISOString() })
                .eq('id', id)
                .eq('status', 'DRAFT'); // Only allow deleting DRAFT requisitions
            
            if (error) throw error;
            await recordPurchaseRequisitionHistory({
                requisitionId: id,
                fromStatus: before?.status || 'DRAFT',
                toStatus: 'DELETED',
                action: 'REQUISITION_DELETED',
                oldValue: before,
                performedByName: userName,
            });
            return { success: true };
        } catch (e: any) {
            if (e.message?.startsWith('Unauthorized')) throw e;
            console.error('[delete-purchase-requisition] Error:', e.message);
            return { success: false, error: e.message };
        }
    });

    // ═══ SUPPLIER SETTLEMENTS ═══════════════════════════════════════════════════
    ipcMain.handle('get-supplier-settlements', async (_e, supplierLedgerId?: number) => {
        requireSession();
        let q = supabase
            .from('supplier_settlements')
            .select('*, purchase_bill:purchase_bills(bill_number, bill_date, grand_total), supplier:ledgers(name)')
            .is('deleted_at', null)
            .order('settlement_date', { ascending: false });
        if (supplierLedgerId) q = q.eq('supplier_ledger_id', supplierLedgerId);
        const { data, error } = await q;
        if (error) throw error;
        return decryptRows(data || []).map((row: any) => ({
            ...row,
            supplier_name: row.supplier?.name || null,
            purchase_bill_number: row.purchase_bill?.bill_number || null,
        }));
    });

    ipcMain.handle('create-supplier-settlement', async (_e, settlement: any) => {
        const session = requireSession();
        if (!isSessionAdminOrSuper(session)) {
            throw new Error('Unauthorized: Admin or Super Admin access required');
        }
        const actor = session.fullName || session.username;
        const payload = {
            supplier_ledger_id: Number(settlement.supplierLedgerId),
            purchase_bill_id: settlement.purchaseBillId ? Number(settlement.purchaseBillId) : null,
            settlement_date: settlement.settlementDate || new Date().toISOString(),
            settlement_amount: Number(settlement.settlementAmount) || 0,
            payment_method: settlement.paymentMethod || '',
            reference_number: settlement.referenceNumber || '',
            settlement_status: settlement.settlementStatus || 'POSTED',
            remarks: settlement.remarks || '',
            company_id: 1,
            created_by: Number(session.id) || null,
            created_by_name: actor,
            updated_by: Number(session.id) || null,
            updated_by_name: actor,
        };
        const { data, error } = await supabase.from('supplier_settlements').insert(payload).select('id').single();
        if (error) throw error;

        const paymentStatus = payload.settlement_status === 'SETTLED'
            ? 'SETTLED'
            : payload.settlement_status === 'PARTIAL'
                ? 'PARTIAL'
                : 'OPEN';
        await supabase.from('ledgers').update({ payment_status: paymentStatus }).eq('id', payload.supplier_ledger_id);

        await writeAuditLog({
            module: 'Procurement',
            action: 'SUPPLIER_SETTLEMENT_CREATED',
            entity_type: 'supplier_ledger',
            entity_id: payload.supplier_ledger_id,
            description: `Settlement ${payload.settlement_status} for supplier ledger ${payload.supplier_ledger_id}`,
            new_value: payload,
            performed_by: actor,
        });

        await notifyProcurementWorkflow('Supplier settlement recorded', `Settlement posted for supplier ledger ${payload.supplier_ledger_id}.`);
        return { success: true, id: data.id };
    });

    // ─── SUPPLIER LEDGER DETAIL ───
    // ─── WEBSITE DASHBOARD ───
    ipcMain.handle('website-get-dashboard-data', async () => {
        requireSession();
        try {
            const { count: billCount } = await supabase.from('bills').select('*', { count: 'exact', head: true });
            const { count: customerCount } = await supabase.from('billing_customers').select('*', { count: 'exact', head: true });
            const { count: productCount } = await supabase.from('products').select('*', { count: 'exact', head: true });
            const { data: recentBills } = await supabase.from('bills').select('id, invoice_number, grand_total, created_at').order('created_at', { ascending: false }).limit(5);

            return {
                stats: {
                    totalOrders: billCount || 0,
                    totalCustomers: customerCount || 0,
                    totalProducts: productCount || 0,
                    systemStatus: 'ONLINE'
                },
                trending: recentBills || [],
                logs: []
            };
        } catch (e: any) {
            return {
                stats: { totalOrders: 0, totalCustomers: 0, totalProducts: 0, systemStatus: 'DEGRADED' },
                trending: [],
                logs: []
            };
        }
    });

    // ─── ERROR & DIAGNOSTICS TELEMETRY ───
    ipcMain.handle('report-client-error', async (_e, payload: any) => {
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            const session = SessionManager.getSession();
            TelemetryEngine.getInstance().reportError({
                error: payload?.error || payload?.message || 'Client error',
                source: payload?.source || 'renderer',
                severity: payload?.severity || 'error',
                operation: payload?.operation,
                userRole: session?.role || payload?.userRole,
                metadata: payload?.metadata,
                durationMs: payload?.durationMs,
                activeDb: payload?.activeDb,
                databaseState: payload?.databaseState,
                failoverReason: payload?.failoverReason,
                retryCount: payload?.retryCount
            });
            return { success: true };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('get-telemetry-status', async () => {
        requireSuperadmin();
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            return { success: true, data: TelemetryEngine.getInstance().getStatus() };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('set-telemetry-enabled', async (_e, enabled: boolean) => {
        requireSuperadmin();
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            TelemetryEngine.getInstance().setEnabled(enabled);
            return { success: true, enabled: TelemetryEngine.getInstance().isEnabled() };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('send-diagnostic-test', async () => {
        requireSuperadmin();
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            const res = await TelemetryEngine.getInstance().sendDiagnosticTest();
            return res;
        } catch (e: any) {
            return { success: false, message: e.message };
        }
    });

    ipcMain.handle('export-diagnostic-log', async () => {
        requireSuperadmin();
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            return await TelemetryEngine.getInstance().exportDiagnosticLog();
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('get-admin-error-reports', async (_e, params: any) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            return { success: false, error: 'Unauthorized: Superadmin role required.' };
        }
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            return await TelemetryEngine.getInstance().getAdminErrorReports(params || {});
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('prune-remote-reports', async (_e, params: any) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            return { success: false, error: 'Unauthorized: Superadmin role required.' };
        }
        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            return await TelemetryEngine.getInstance().pruneRemoteReports(params);
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    // ─── MEDIA & IMAGE DIAGNOSTICS ───
    ipcMain.handle('diagnose-image', async (_e, rawSrc: string) => {
        const session = requireSession();
        try {
            const { MediaProtocolService } = await import('./services/media/MediaProtocolService');
            const diag = await MediaProtocolService.getInstance().diagnoseImage(rawSrc);
            if (!isSessionSuperadmin(session)) {
                return { exists: Boolean(diag?.exists), restricted: true };
            }
            return diag;
        } catch (e: any) {
            if (!isSessionSuperadmin(session)) {
                return { exists: false, restricted: true };
            }
            return {
                sourceType: 'unknown',
                normalizedSource: '',
                exists: false,
                loadDurationMs: 0,
                failureReason: e.message || 'diagnose_failed'
            };
        }
    });

    ipcMain.handle('resolve-image-src', (event, imagePath: string) => {
        requireSession();
        if (!imagePath || typeof imagePath !== 'string') return '';
        const trimmed = imagePath.trim();
        if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('data:') && !trimmed.startsWith('app-media://')) {
            const cleanPath = trimmed.startsWith('file://') ? trimmed.replace(/^file:\/\//, '') : trimmed;
            const { MediaProtocolService } = require('./services/media/MediaProtocolService');
            const svc = MediaProtocolService.getInstance();
            if (isUserDataRestrictedPath(cleanPath, svc.getApprovedRoots())) {
                throw new Error('Unauthorized: Restricted userData media path.');
            }
            const grant = svc.grantLocalMediaAccess(cleanPath, event.sender.id);
            if (grant?.url) return grant.url;
        }
        return trimmed;
    });

    ipcMain.handle('grant-local-media-access', (event, filePath: string, ttlMs?: number) => {
        requireSession();
        const { MediaProtocolService } = require('./services/media/MediaProtocolService');
        const svc = MediaProtocolService.getInstance();
        if (typeof filePath === 'string' && isUserDataRestrictedPath(filePath, svc.getApprovedRoots())) {
            throw new Error('Unauthorized: Restricted userData media path.');
        }
        return svc.grantLocalMediaAccess(filePath, event.sender.id, ttlMs);
    });

    ipcMain.handle('revoke-local-media-access', (_event, token: string) => {
        requireSession();
        const { MediaProtocolService } = require('./services/media/MediaProtocolService');
        return MediaProtocolService.getInstance().revokeGrant(token);
    });

    // ─── NAS SMART CONNECTION MANAGER ───
    ipcMain.handle('get-nas-connection-status', async () => {
        requireSuperadmin();
        try {
            return NASConnectionManager.getInstance().getSafeStatus();
        } catch {
            return { status: 'Offline', lastSync: 0, isNasOnline: false };
        }
    });

    // ─── WINDOWS NOTIFICATION CENTER ───
    ipcMain.handle('get-notification-settings', async () => {
        try {
            return WindowsNotificationService.getInstance().getSettings();
        } catch {
            return {
                enabled: true,
                orderNotifications: true,
                updateNotifications: true,
                systemNotifications: true,
                connectionNotifications: true
            };
        }
    });

    ipcMain.handle('update-notification-settings', async (_e, settings: any) => {
        try {
            return WindowsNotificationService.getInstance().updateSettings(settings);
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('show-windows-notification', async (_e, options: any) => {
        try {
            return WindowsNotificationService.getInstance().showNotification(options);
        } catch {
            return false;
        }
    });

    // ─── APPLICATION WATCHDOG & STABILITY ───
    ipcMain.on('watchdog-pong', () => {
        try {
            WatchdogService.getInstance().recordRendererHeartbeat();
        } catch {}
    });

    ipcMain.handle('get-stability-diagnostics', async () => {
        requireSuperadmin();
        try {
            return WatchdogService.getInstance().getSanitizedDiagnostics();
        } catch {
            return [];
        }
    });

    // ─── SMART FAILOVER, DURABLE OUTBOX & 1GB QUOTA ───
    ipcMain.handle('get-outbox-status', async () => {
        requireSuperadmin();
        try {
            return DurableOutboxService.getInstance().getStats();
        } catch {
            return {
                totalPending: 0,
                bufferedSupabase: 0,
                blockedDependencies: 0,
                deadLetterCount: 0,
                oldestPendingTime: null,
                recentErrors: []
            };
        }
    });

    ipcMain.handle('get-dead-letter-operations', async () => {
        requireSuperadmin();
        try {
            return DurableOutboxService.getInstance().getDeadLetters();
        } catch {
            return [];
        }
    });

    ipcMain.handle('replay-dead-letter-operation', async (_e, id: string) => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Superadmin privileges required.');
        }
        try {
            return { success: DurableOutboxService.getInstance().replayDeadLetter(id) };
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

    ipcMain.handle('replay-all-dead-letters', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Superadmin privileges required.');
        }
        try {
            return { count: DurableOutboxService.getInstance().replayAllDeadLetters() };
        } catch (e: any) {
            return { count: 0, error: e.message };
        }
    });

    ipcMain.handle('get-supabase-quota-status', async () => {
        requireSuperadmin();
        try {
            return SupabaseQuotaManager.getInstance().getQuotaStatus();
        } catch {
            return null;
        }
    });

    ipcMain.handle('audit-supabase-quota', async () => {
        const session = requireSession();
        if (!isSessionSuperadmin(session)) {
            throw new Error('Forbidden: Superadmin privileges required.');
        }
        try {
            return await SupabaseQuotaManager.getInstance().auditUsage();
        } catch (e: any) {
            return { error: e.message };
        }
    });

    ipcMain.handle('get-consolidated-health', async () => {
        requireSuperadmin();
        try {
            const engine = ConsolidatedHealthEngine.getInstance();
            return {
                state: engine.getCurrentState(),
                probes: engine.getProbeDetails()
            };
        } catch {
            return null;
        }
    });

    ipcMain.handle('get-pending-uploads', async () => {
        requireSuperadmin();
        try {
            return DurableUploadService.getInstance().getStagedUploads();
        } catch {
            return [];
        }
    });

    ipcMain.handle('retry-staged-upload', async (_e, id: string) => {
        requireSession();
        try {
            return await DurableUploadService.getInstance().dispatchUpload(id);
        } catch (e: any) {
            return { success: false, error: e.message };
        }
    });

} // end registerHandlers
