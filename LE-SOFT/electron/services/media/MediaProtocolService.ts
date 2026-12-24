/**
 * MediaProtocolService.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Secure Privileged Media Protocol & Image Resolution Service for LE-SOFT.
 *
 * Resolves production image loading failures across Windows & macOS:
 *  - Eliminates "Not allowed to load local resource" Chromium security errors.
 *  - Enforces strict per-file authorization grants and an approved-root model for local files.
 *  - Validates paths using realpath and filesystem metadata to prevent traversal and symlink escapes.
 *  - Corrects Windows path encoding, backslashes, drive letters, and spaces.
 *  - Injects Cloudflare Access headers for TrueNAS storage (storage.lenas.me).
 *  - Caches remote and NAS images locally in userData/image-cache for instant
 *    offline availability.
 *  - Retains strict webSecurity and CSP (zero disabled security flags, bypassCSP: false).
 *  - Captures sanitized technical diagnostics on image failure without logging PII.
 */

import { app, net, protocol } from 'electron';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { pathToFileURL } from 'url';
import { getCfAccessHeaders, getNasStorageAuthHeaders, getNasStorageCandidates, getNasStorageUrl } from '../../supabase';
import { isApprovedCloudflareTunnelUrl } from '../../utils/cloudflareTunnel';
import { decodePathSegments, encodePathSegments } from '../../../src/utils/mediaPath';

export interface SafeImageDiagnostic {
    sourceType: 'local_file' | 'nas_storage' | 'supabase_storage' | 'remote_http' | 'data_url' | 'unknown';
    normalizedSource: string;
    exists: boolean;
    httpStatus?: number;
    fileSize?: number;
    loadDurationMs: number;
    failureReason?: string;
}

export interface LocalMediaGrant {
    token: string;
    realPath: string;
    windowId: number | null;
    expiresAt: number;
    revoked: boolean;
    mimeType: string;
    fileSize: number;
}

const MIME_MAP: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.bmp': 'image/bmp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.dwg': 'application/octet-stream',
    '.dxf': 'application/octet-stream',
    '.step': 'application/octet-stream',
    '.stp': 'application/octet-stream'
};

export class MediaProtocolService {
    private static instance: MediaProtocolService | null = null;
    private cacheDir: string;
    private approvedRoots: string[] = [];
    private grants = new Map<string, LocalMediaGrant>();
    private isInitialized = false;

    private constructor() {
        const userData = app?.getPath ? app.getPath('userData') : path.join(process.env.APPDATA || process.cwd(), 'le-soft');
        this.cacheDir = path.join(userData, 'image-cache');
        try {
            fs.mkdirSync(this.cacheDir, { recursive: true });
        } catch {}

        this.approvedRoots = [
            path.resolve(this.cacheDir),
            path.resolve(path.join(userData, 'temp')),
            path.resolve(path.join(userData, 'cad-cache')),
            path.resolve(path.join(userData, 'test-images'))
        ];
    }

    public static getInstance(): MediaProtocolService {
        if (!MediaProtocolService.instance) {
            MediaProtocolService.instance = new MediaProtocolService();
        }
        return MediaProtocolService.instance;
    }

    /**
     * Resets the singleton instance (primarily for isolated test fixtures).
     */
    public static resetInstance(): void {
        MediaProtocolService.instance = null;
    }

    /**
     * MUST be called before app.whenReady() to register the scheme with standard privileges.
     */
    public static registerSchemeAsPrivileged(): void {
        try {
            protocol.registerSchemesAsPrivileged([
                {
                    scheme: 'app-media',
                    privileges: {
                        standard: true,
                        secure: true,
                        supportFetchAPI: true,
                        corsEnabled: true,
                        stream: true,
                        bypassCSP: false
                    }
                }
            ]);
        } catch (e: any) {
            console.warn('[MediaProtocol] Failed to register privileged scheme (may already be registered):', e.message);
        }
    }

    /**
     * Returns a copy of the currently configured approved root paths.
     */
    public getApprovedRoots(): string[] {
        return [...this.approvedRoots];
    }

    /**
     * Registers an approved root directory (e.g. workspace temp or cache directories).
     */
    public addApprovedRoot(rootPath: string): void {
        if (!rootPath || typeof rootPath !== 'string') return;
        const normalized = path.resolve(rootPath);
        if (!this.approvedRoots.includes(normalized)) {
            this.approvedRoots.push(normalized);
        }
    }

    /**
     * Removes an approved root directory.
     */
    public removeApprovedRoot(rootPath: string): void {
        const normalized = path.resolve(rootPath);
        this.approvedRoots = this.approvedRoots.filter(r => r !== normalized);
    }

    /**
     * Grants explicit, short-lived authorization for a renderer window to access a local file.
     * Returns an opaque grant URL that hides the underlying filesystem path.
     */
    public grantLocalMediaAccess(filePath: string, windowId?: number | null, ttlMs = 15 * 60 * 1000): { token: string; url: string; expiresAt: number } {
        if (!filePath || typeof filePath !== 'string') {
            throw new Error('Invalid file path supplied for media grant.');
        }

        let cleanPath = decodePathSegments(filePath.trim());
        if (cleanPath.startsWith('file://')) {
            cleanPath = cleanPath.replace(/^file:\/\//i, '');
        }
        if (process.platform === 'win32') {
            if (/^\/[a-zA-Z]:/.test(cleanPath)) {
                cleanPath = cleanPath.slice(1);
            }
            cleanPath = path.normalize(cleanPath);
        }

        if (!fs.existsSync(cleanPath)) {
            throw new Error(`File does not exist: ${cleanPath}`);
        }

        let realPath: string;
        try {
            realPath = fs.realpathSync(cleanPath);
        } catch (err: any) {
            throw new Error(`Cannot resolve real filesystem path: ${err.message}`);
        }

        const stat = fs.statSync(realPath);
        if (stat.isDirectory()) {
            throw new Error(`Cannot grant media access to a directory: ${realPath}`);
        }
        if (!stat.isFile()) {
            throw new Error(`Target is not a regular file: ${realPath}`);
        }

        const ext = path.extname(realPath).toLowerCase();
        const mimeType = MIME_MAP[ext];
        if (!mimeType) {
            throw new Error(`Unsupported media format (${ext}) for path: ${realPath}`);
        }

        this.pruneExpiredGrants();

        const token = 'g_' + crypto.randomBytes(24).toString('hex');
        const expiresAt = Date.now() + ttlMs;

        const grant: LocalMediaGrant = {
            token,
            realPath,
            windowId: windowId ?? null,
            expiresAt,
            revoked: false,
            mimeType,
            fileSize: stat.size
        };

        this.grants.set(token, grant);

        const url = windowId !== null && windowId !== undefined
            ? `app-media://grant/${token}?w=${windowId}`
            : `app-media://grant/${token}`;

        return { token, url, expiresAt };
    }

    /**
     * Revokes an active media grant by token.
     */
    public revokeGrant(token: string): boolean {
        const grant = this.grants.get(token);
        if (grant) {
            grant.revoked = true;
            this.grants.delete(token);
            return true;
        }
        return false;
    }

    /**
     * Revokes all active grants associated with a specific renderer window ID.
     */
    public revokeGrantsForWindow(windowId: number): void {
        for (const [token, grant] of this.grants.entries()) {
            if (grant.windowId === windowId) {
                grant.revoked = true;
                this.grants.delete(token);
            }
        }
    }

    /**
     * Removes expired grants from memory.
     */
    public pruneExpiredGrants(): void {
        const now = Date.now();
        for (const [token, grant] of this.grants.entries()) {
            if (grant.expiresAt <= now || grant.revoked) {
                this.grants.delete(token);
            }
        }
    }

    /**
     * Resolves caller window ID strictly preferring Electron's request.webContentsId over query params.
     */
    public resolveRequestCallerWindowId(request: Request): number | null {
        const rawReqWindowId = (request as any)?.webContentsId;
        if (typeof rawReqWindowId === 'number' && Number.isInteger(rawReqWindowId)) {
            return rawReqWindowId;
        }
        try {
            const urlObj = new URL(request.url);
            const queryW = urlObj.searchParams.get('w');
            return queryW !== null && /^\d+$/.test(queryW) ? parseInt(queryW, 10) : null;
        } catch {
            return null;
        }
    }

    /**
     * Initializes the protocol handler once Electron app is ready.
     */
    public initialize(): void {
        if (this.isInitialized) return;
        this.isInitialized = true;

        protocol.handle('app-media', async (request: Request) => {
            const urlStr = request.url;
            try {
                if (urlStr.includes('\0') || /(?:^|[\\/?&])(?:\.\.|%2e%2e)(?:[\\/]|$)/i.test(urlStr)) {
                    return new Response('Forbidden: Invalid media path', { status: 403 });
                }
                const urlObj = new URL(urlStr);
                const host = urlObj.hostname.toLowerCase();
                const callerWindowId = this.resolveRequestCallerWindowId(request);

                if (host === 'grant') {
                    const token = urlObj.pathname.replace(/^\/+/, '').split('/')[0];
                    return await this.handleGrantedFile(token, callerWindowId);
                } else if (host === 'local') {
                    const tokenQuery = urlObj.searchParams.get('token') || urlObj.searchParams.get('grant');
                    return await this.handleLocalFile(urlObj.pathname, callerWindowId, tokenQuery);
                } else if (host === 'nas' || host === 'remote') {
                    return await this.handleRemoteMedia(urlObj);
                }

                return new Response('Invalid media host', { status: 400 });
            } catch (err: any) {
                console.error('[MediaProtocol] Error serving media request:', err.message);
                return new Response(`Media load error: ${err.message}`, { status: 500 });
            }
        });

        console.log('[MediaProtocol] app-media protocol handler successfully registered with local media grants.');
    }

    /**
     * Serves an authorized file identified by an opaque grant token.
     */
    public async handleGrantedFile(token: string, callerWindowId?: number | null): Promise<Response> {
        if (!token || !this.grants.has(token)) {
            return new Response('Forbidden: Unapproved media grant', { status: 403 });
        }

        const grant = this.grants.get(token)!;

        if (grant.revoked) {
            return new Response('Forbidden: Revoked media grant', { status: 403 });
        }

        if (Date.now() > grant.expiresAt) {
            return new Response('Forbidden: Expired media grant', { status: 403 });
        }

        if (grant.windowId !== null) {
            if (callerWindowId === null || callerWindowId === undefined || !Number.isInteger(callerWindowId) || grant.windowId !== callerWindowId) {
                return new Response('Forbidden: Cross-window media access prohibited', { status: 403 });
            }
        }

        if (!fs.existsSync(grant.realPath)) {
            return new Response('File Not Found', { status: 404 });
        }

        try {
            const currentReal = fs.realpathSync(grant.realPath);
            if (currentReal !== grant.realPath) {
                return new Response('Forbidden: Path resolution mismatch', { status: 403 });
            }
        } catch {
            return new Response('Forbidden: Cannot resolve realpath', { status: 403 });
        }

        const stat = fs.statSync(grant.realPath);
        if (stat.isDirectory()) {
            return new Response('Cannot serve directory', { status: 403 });
        }

        const fileUrl = pathToFileURL(grant.realPath).toString();
        const response = await net.fetch(fileUrl);

        const newHeaders = new Headers(response.headers);
        newHeaders.set('Content-Type', grant.mimeType);
        newHeaders.set('Cache-Control', 'private, max-age=3600');
        newHeaders.set('X-Content-Type-Options', 'nosniff');
        newHeaders.delete('Access-Control-Allow-Origin');

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders
        });
    }

    /**
     * Serves local filesystem files safely with strict authorization and traversal defense.
     */
    public async handleLocalFile(pathname: string, callerWindowId?: number | null, tokenQuery?: string | null): Promise<Response> {
        // Traversal and injection defense
        if (pathname.includes('..') || /%2e%2e/i.test(pathname) || pathname.includes('\0')) {
            return new Response('Bad Request: Invalid path traversal', { status: 400 });
        }

        // Check if the first segment is an opaque grant token
        const potentialToken = pathname.replace(/^\/+/, '').split('/')[0];
        if (this.grants.has(potentialToken)) {
            return await this.handleGrantedFile(potentialToken, callerWindowId);
        }

        if (tokenQuery && this.grants.has(tokenQuery)) {
            return await this.handleGrantedFile(tokenQuery, callerWindowId);
        }

        let cleanPath = decodePathSegments(pathname);

        // Windows path normalization: e.g. /C:/path/file.png -> C:\path\file.png
        if (process.platform === 'win32') {
            if (/^\/[a-zA-Z]:/.test(cleanPath)) {
                cleanPath = cleanPath.slice(1);
            }
            cleanPath = path.normalize(cleanPath);
        }

        // Verify file existence
        if (!fs.existsSync(cleanPath)) {
            return new Response('File Not Found', { status: 404 });
        }

        let realPath: string;
        try {
            realPath = fs.realpathSync(cleanPath);
        } catch {
            return new Response('Forbidden: Unresolvable filesystem path', { status: 403 });
        }

        // Validate whether realPath resides within any approved root
        const isInsideApprovedRoot = this.getApprovedRoots().some(root => {
            try {
                if (!fs.existsSync(root)) return false;
                const realRoot = fs.realpathSync(root);
                return realPath === realRoot || realPath.startsWith(realRoot + path.sep);
            } catch {
                return false;
            }
        });

        // If not inside an approved root, check if an explicit valid grant matches this realPath
        const matchingGrant = Array.from(this.grants.values()).find(
            g => !g.revoked && Date.now() <= g.expiresAt && g.realPath === realPath
        );

        if (!isInsideApprovedRoot && !matchingGrant) {
            // Strictly fail closed. Do not silently fall back to arbitrary local filesystem access.
            return new Response('Forbidden: Local filesystem path is not authorized', { status: 403 });
        }

        if (matchingGrant && matchingGrant.windowId !== null && callerWindowId !== null && callerWindowId !== undefined) {
            if (matchingGrant.windowId !== callerWindowId) {
                return new Response('Forbidden: Cross-window media access prohibited', { status: 403 });
            }
        }

        const stat = fs.statSync(realPath);
        if (stat.isDirectory()) {
            return new Response('Cannot serve directory', { status: 403 });
        }

        const ext = path.extname(realPath).toLowerCase();
        const mimeType = matchingGrant?.mimeType || MIME_MAP[ext] || 'application/octet-stream';

        // Use Electron net.fetch on file:/// URL to stream binary data efficiently
        const fileUrl = pathToFileURL(realPath).toString();
        const response = await net.fetch(fileUrl);

        const newHeaders = new Headers(response.headers);
        newHeaders.set('Content-Type', mimeType);
        newHeaders.set('Cache-Control', 'max-age=86400');
        newHeaders.set('X-Content-Type-Options', 'nosniff');
        newHeaders.set('Access-Control-Allow-Origin', '*');

        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders
        });
    }

    /**
     * Serves remote/NAS files with multi-endpoint fallback, Cloudflare Access headers, and disk caching.
     */
    public async handleRemoteMedia(urlObj: URL): Promise<Response> {
        let isNas = urlObj.hostname === 'nas';
        let rawPath = '';
        let targetUrl = '';

        if (isNas) {
            rawPath = urlObj.pathname.replace(/^\/+/, '');
        } else {
            // URLSearchParams already decodes query values; do not decode them twice.
            targetUrl = urlObj.searchParams.get('url') || '';
            if (targetUrl) {
                let parsed: URL;
                try {
                    parsed = new URL(targetUrl);
                } catch {
                    return new Response('Invalid remote URL', { status: 400 });
                }

                const isExactNasHost = parsed.hostname.toLowerCase() === 'storage.lenas.me';
                const isLegacyNasHost =
                    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(parsed.hostname) &&
                    (parsed.port === '8080' || parsed.port === '8081');

                if (isExactNasHost || isLegacyNasHost) {
                    isNas = true;
                    rawPath = parsed.pathname.replace(/^\/+/, '');
                }
            }
        }

        if (!isNas && (!targetUrl || !/^https?:\/\//i.test(targetUrl))) {
            return new Response('Invalid remote URL', { status: 400 });
        }

        // Clean and normalize the subpath (decoding spaces / percent-encoded characters)
        const cleanSubPath = isNas ? decodePathSegments(rawPath).replace(/^\/+/, '') : '';
        if (isNas && (!cleanSubPath || cleanSubPath.includes('\0') || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(cleanSubPath))) {
            return new Response('Forbidden: Invalid NAS media path', { status: 403 });
        }
        if (!isNas) {
            try {
                const remoteHost = new URL(targetUrl).hostname.toLowerCase().replace(/^\[|\]$/g, '');
                if (
                    remoteHost === 'localhost' ||
                    remoteHost === '::1' ||
                    remoteHost.endsWith('.local') ||
                    /^(127\.|10\.|169\.254\.|192\.168\.|0\.)/.test(remoteHost) ||
                    /^172\.(1[6-9]|2\d|3[01])\./.test(remoteHost)
                ) {
                    return new Response('Forbidden: Internal network media URL blocked', { status: 403 });
                }
            } catch {
                return new Response('Invalid remote URL', { status: 400 });
            }
        }
        const ext = path.extname(isNas ? cleanSubPath : new URL(targetUrl).pathname).toLowerCase() || '.webp';

        // 1. Check local disk cache (keyed by clean subpath for NAS, or targetUrl for other remote URLs)
        const cacheKey = isNas ? `nas:${cleanSubPath}` : targetUrl;
        const cacheHash = crypto.createHash('sha256').update(cacheKey).digest('hex').slice(0, 32);
        const cacheFile = path.join(this.cacheDir, `${cacheHash}${ext}`);

        if (fs.existsSync(cacheFile)) {
            try {
                const stat = fs.statSync(cacheFile);
                if (stat.size > 0) {
                    const mimeType = MIME_MAP[ext] || 'image/webp';
                    const fileUrl = pathToFileURL(cacheFile).toString();
                    const cachedResponse = await net.fetch(fileUrl);
                    const headers = new Headers(cachedResponse.headers);
                    headers.set('Content-Type', mimeType);
                    headers.set('X-Cache-Status', 'HIT');
                    headers.set('Access-Control-Allow-Origin', '*');
                    return new Response(cachedResponse.body, { headers });
                }
            } catch {}
        }

        // 2. Fetch from network
        if (isNas) {
            const candidates = typeof getNasStorageCandidates === 'function' ? getNasStorageCandidates() : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];
            const encodedSubPath = encodePathSegments(cleanSubPath);
            const cfHeaders = typeof getCfAccessHeaders === 'function' ? getCfAccessHeaders() : {};
            const storageAuthHeaders = typeof getNasStorageAuthHeaders === 'function' ? getNasStorageAuthHeaders() : {};

            let lastStatus = 502;
            let lastErrorMsg = 'NAS storage unreachable';

            for (const base of candidates) {
                const candidateUrl = `${base.replace(/\/$/, '')}/${encodedSubPath}`;
                const isTunnel = isApprovedCloudflareTunnelUrl(candidateUrl);
                const fetchHeaders: Record<string, string> = { ...storageAuthHeaders, ...(isTunnel ? cfHeaders : {}) };

                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 2500);

                    let res: any;
                    try {
                        res = await net.fetch(candidateUrl, {
                            headers: fetchHeaders,
                            signal: controller.signal
                        });
                    } catch (netErr: any) {
                        if (typeof fetch === 'function') {
                            res = await fetch(candidateUrl, {
                                headers: fetchHeaders,
                                signal: controller.signal
                            });
                        } else {
                            throw netErr;
                        }
                    }
                    clearTimeout(timeoutId);

                    if (res.ok && res.status === 200) {
                        const buffer = Buffer.from(await res.arrayBuffer());

                        // Write to cache asynchronously
                        fs.promises.writeFile(cacheFile, buffer).catch(err => {
                            console.warn('[MediaProtocol] Failed to cache image:', err.message);
                        });

                        const mimeType = res.headers.get('content-type') || MIME_MAP[ext] || 'image/webp';
                        const headers = new Headers();
                        headers.set('Content-Type', mimeType);
                        headers.set('Content-Length', String(buffer.length));
                        headers.set('X-Cache-Status', 'MISS');
                        headers.set('Access-Control-Allow-Origin', '*');

                        return new Response(buffer, { headers });
                    }

                    lastStatus = res.status;
                    lastErrorMsg = `HTTP ${res.status}`;
                } catch (err: any) {
                    lastErrorMsg = err.message || 'fetch_failed';
                }
            }

            console.warn(`[MediaProtocol] ${urlObj.href} → resolved: nas_storage → response: ${lastStatus} (${lastErrorMsg}) → cache: MISS`);
            return new Response(`NAS storage error: ${lastErrorMsg}`, { status: lastStatus });
        } else {
            // General remote HTTP/HTTPS image
            try {
                const res = await net.fetch(targetUrl);
                if (!res.ok) {
                    console.warn(`[MediaProtocol] ${urlObj.href} → resolved: remote_http → response: ${res.status} → cache: MISS`);
                    return new Response(`Remote error: HTTP ${res.status}`, { status: res.status });
                }
                const buffer = Buffer.from(await res.arrayBuffer());
                fs.promises.writeFile(cacheFile, buffer).catch(() => {});
                const mimeType = res.headers.get('content-type') || MIME_MAP[ext] || 'image/webp';
                const headers = new Headers();
                headers.set('Content-Type', mimeType);
                headers.set('Content-Length', String(buffer.length));
                headers.set('X-Cache-Status', 'MISS');
                return new Response(buffer, { headers });
            } catch (fetchErr: any) {
                console.warn(`[MediaProtocol] ${urlObj.href} → resolved: remote_http → error: ${fetchErr.message} → cache: MISS`);
                return new Response(`Network fetch failed: ${fetchErr.message}`, { status: 502 });
            }
        }
    }

    /**
     * Diagnoses an image source and produces safe technical metrics.
     */
    public async diagnoseImage(rawSrc?: string | null): Promise<SafeImageDiagnostic> {
        const t0 = Date.now();
        if (!rawSrc || !rawSrc.trim()) {
            return {
                sourceType: 'unknown',
                normalizedSource: '',
                exists: false,
                loadDurationMs: 0,
                failureReason: 'empty_source'
            };
        }

        const trimmed = rawSrc.trim();

        // 1. Data URL
        if (/^data:image\//i.test(trimmed)) {
            return {
                sourceType: 'data_url',
                normalizedSource: trimmed.slice(0, 30) + '...',
                exists: true,
                fileSize: trimmed.length,
                loadDurationMs: Date.now() - t0
            };
        }

        // 2. app-media:// protocol URL
        if (/^app-media:\/\//i.test(trimmed)) {
            try {
                const u = new URL(trimmed);
                if (u.hostname === 'grant') {
                    const token = u.pathname.replace(/^\/+/, '').split('/')[0];
                    const grant = this.grants.get(token);
                    if (grant && !grant.revoked && Date.now() <= grant.expiresAt && fs.existsSync(grant.realPath)) {
                        return {
                            sourceType: 'local_file',
                            normalizedSource: `app-media://grant/${token}`,
                            exists: true,
                            fileSize: grant.fileSize,
                            loadDurationMs: Date.now() - t0
                        };
                    }
                    return {
                        sourceType: 'local_file',
                        normalizedSource: `app-media://grant/${token}`,
                        exists: false,
                        loadDurationMs: Date.now() - t0,
                        failureReason: 'grant_invalid_or_expired'
                    };
                } else if (u.hostname === 'local') {
                    return this.diagnoseImage(u.pathname);
                } else if (u.hostname === 'nas') {
                    const cleanSub = decodePathSegments(u.pathname).replace(/^\/+/, '');
                    const cacheKey = `nas:${cleanSub}`;
                    const ext = path.extname(cleanSub).toLowerCase() || '.webp';
                    const cacheHash = crypto.createHash('sha256').update(cacheKey).digest('hex').slice(0, 32);
                    const cacheFile = path.join(this.cacheDir, `${cacheHash}${ext}`);

                    if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 0) {
                        return {
                            sourceType: 'nas_storage',
                            normalizedSource: `https://storage.lenas.me/${cleanSub}`,
                            exists: true,
                            httpStatus: 200,
                            fileSize: fs.statSync(cacheFile).size,
                            loadDurationMs: Date.now() - t0
                        };
                    }

                    // Test network candidates
                    const candidates = typeof getNasStorageCandidates === 'function' ? getNasStorageCandidates() : ['http://100.88.85.6:8081', 'https://storage.lenas.me'];
                    const encodedSub = encodePathSegments(cleanSub);
                    const cfHeaders = typeof getCfAccessHeaders === 'function' ? getCfAccessHeaders() : {};
                    const storageAuthHeaders = typeof getNasStorageAuthHeaders === 'function' ? getNasStorageAuthHeaders() : {};

                    for (const base of candidates) {
                        const candidateUrl = `${base.replace(/\/$/, '')}/${encodedSub}`;
                        try {
                            const isTunnel = isApprovedCloudflareTunnelUrl(candidateUrl);
                            const res = await net.fetch(candidateUrl, {
                                method: 'HEAD',
                                headers: { ...storageAuthHeaders, ...(isTunnel ? cfHeaders : {}) }
                            });
                            if (res.ok && res.status === 200) {
                                return {
                                    sourceType: 'nas_storage',
                                    normalizedSource: `https://storage.lenas.me/${cleanSub}`,
                                    exists: true,
                                    httpStatus: 200,
                                    loadDurationMs: Date.now() - t0
                                };
                            }
                        } catch {}
                    }

                    return {
                        sourceType: 'nas_storage',
                        normalizedSource: `https://storage.lenas.me/${cleanSub}`,
                        exists: false,
                        loadDurationMs: Date.now() - t0,
                        failureReason: 'nas_storage_unreachable'
                    };
                }
            } catch {}
        }

        // 3. Remote URL (http / https)
        if (/^https?:\/\//i.test(trimmed)) {
            let remoteUrl: URL;
            try {
                remoteUrl = new URL(trimmed);
            } catch {
                return {
                    sourceType: 'unknown',
                    normalizedSource: '',
                    exists: false,
                    loadDurationMs: Date.now() - t0,
                    failureReason: 'invalid_url'
                };
            }

            const isIPv4Host = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(remoteUrl.hostname);
            const isLegacyNas = isIPv4Host && (remoteUrl.port === '8080' || remoteUrl.port === '8081');
            if (isIPv4Host && remoteUrl.port === '8080') {
                const cleanSub = decodePathSegments(remoteUrl.pathname).replace(/^\/+/, '');
                return this.diagnoseImage('app-media://nas/' + encodePathSegments(cleanSub));
            }

            const isNas = remoteUrl.hostname.toLowerCase() === 'storage.lenas.me' || isLegacyNas;
            const isSupabase =
                remoteUrl.hostname.toLowerCase().endsWith('.supabase.co') &&
                remoteUrl.pathname.includes('/storage/');
            const sourceType = isNas ? 'nas_storage' : (isSupabase ? 'supabase_storage' : 'remote_http');

            // Exclude query parameters so access tokens are never written to diagnostics.
            const safeUrl = remoteUrl.origin + remoteUrl.pathname;

            try {
                // Cloudflare Access credentials are sent only to the exact trusted HTTPS tunnel host.
                const cfHeaders =
                    isApprovedCloudflareTunnelUrl(trimmed) &&
                    typeof getCfAccessHeaders === 'function'
                        ? getCfAccessHeaders()
                        : {};
                const res = await net.fetch(trimmed, { method: 'HEAD', headers: cfHeaders });
                return {
                    sourceType,
                    normalizedSource: safeUrl,
                    exists: res.ok,
                    httpStatus: res.status,
                    loadDurationMs: Date.now() - t0,
                    failureReason: res.ok ? undefined : 'HTTP_' + res.status
                };
            } catch (err: any) {
                return {
                    sourceType,
                    normalizedSource: safeUrl,
                    exists: false,
                    loadDurationMs: Date.now() - t0,
                    failureReason: err.message || 'fetch_failed'
                };
            }
        }

        // 4. Local File Path
        let localPath = trimmed;
        if (localPath.startsWith('file://')) {
            localPath = decodePathSegments(localPath.replace(/^file:\/\//i, ''));
        }
        if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(localPath)) {
            localPath = localPath.slice(1);
        }
        localPath = path.normalize(localPath);

        // Sanitize path for safe diagnostic (replace Windows or POSIX username with [USER])
        const sanitizedPath = localPath
            .replace(/Users\\[^\\]+/i, 'Users\\[USER]')
            .replace(/\/Users\/[^/]+/i, '/Users/[USER]');

        const exists = fs.existsSync(localPath);
        let fileSize: number | undefined;
        let failureReason: string | undefined;

        if (exists) {
            try {
                fileSize = fs.statSync(localPath).size;
            } catch (e: any) {
                failureReason = 'stat_failed: ' + e.message;
            }
        } else {
            failureReason = 'file_not_found';
        }

        return {
            sourceType: 'local_file',
            normalizedSource: sanitizedPath,
            exists,
            fileSize,
            loadDurationMs: Date.now() - t0,
            failureReason
        };
    }
}
