import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { app } from 'electron';
import os from 'os';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { DatabaseFailoverEngine } from './services/DatabaseFailoverEngine';
import { createFailoverAwareQueryProxy } from './services/FailoverQueryProxy';
import { MakeCloudGatewayClient } from './services/make/MakeCloudGatewayClient';
import { ENCRYPTED_URL, ENCRYPTED_ANON_KEY, PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from './credentials';
import {
    encryptPrivilegedSecret,
    decryptPrivilegedSecret,
    encryptStandardSecret,
    decryptStandardSecret,
    isSafeStorageAvailable,
    getUserDataPath,
} from './secure-storage';
import { isLicensed } from './license-manager';
import { assertNonProductionEndpoints, getRuntimeEnvironment, isAllowedNonProductionEndpoint, isLoopbackEndpoint, isNonProductionEnvironment } from './runtime-environment';
import { refreshEncryptionKeyIfInitialized } from './field-encryption';
import { isApprovedCloudflareDbTunnelUrl, isApprovedCloudflareTunnelUrl } from './utils/cloudflareTunnel';
import { PRODUCTION_TRUENAS_ENDPOINTS } from './config/production-endpoints';


// ─────────────────────────────────────────────────────────────────────────────
// Config path — stored in the OS user-data directory (never in Git)
// macOS:   ~/Library/Application Support/<productName>/supabase-config.json
// Windows: %APPDATA%\LESOFT\supabase-config.json (canonical write target)
// ─────────────────────────────────────────────────────────────────────────────
export type ConfigMigrationStatus = 'canonical' | 'none' | 'legacy_ready' | 'migrated' | 'conflict';

export interface ConfigMigrationDiagnostics {
    status: ConfigMigrationStatus;
    source: 'canonical' | 'legacy' | 'none';
    conflictingCandidateCount: number;
    detail: string;
}

let lastConfigMigrationDiagnostics: ConfigMigrationDiagnostics = {
    status: 'none',
    source: 'none',
    conflictingCandidateCount: 0,
    detail: 'Configuration has not been loaded yet.'
};

let legacyMigrationTestOverride: boolean | null = null;
let lastLegacyConflictLogKey: string | null = null;

/**
 * For testing R1 legacy migration deterministically inside isolated temp dirs.
 * Disabled in packaged production builds.
 */
export function _setLegacyConfigMigrationForTesting(enabled: boolean | null): void {
    if (app?.isPackaged) {
        legacyMigrationTestOverride = null;
        throw new Error('_setLegacyConfigMigrationForTesting is disabled in packaged production builds.');
    }
    legacyMigrationTestOverride = enabled;
}

export function getConfigMigrationDiagnostics(): ConfigMigrationDiagnostics {
    return { ...lastConfigMigrationDiagnostics };
}

function normalizeFsPath(filePath: string): string {
    const resolved = path.resolve(filePath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Returns a filesystem-aware identity key for an existing file so duplicate
 * spellings (macOS case-insensitive APFS, Windows case-insensitive NTFS, or
 * symlinks on any OS) collapse to one candidate without blindly lowercasing
 * distinct files on case-sensitive Linux filesystems.
 */
function getExistingFileIdentity(filePath: string): string {
    const resolved = path.resolve(filePath);
    let realPath = resolved;
    try {
        realPath = fs.realpathSync.native(resolved);
    } catch {
        // Fall back to resolved path if realpath is unavailable.
    }
    try {
        const stat = fs.statSync(realPath, { bigint: true });
        if (stat.ino !== BigInt(0)) {
            return `ino:${stat.dev.toString()}:${stat.ino.toString()}`;
        }
    } catch {
        // Fall back to canonical path identity when inode metadata is unavailable.
    }
    return `path:${normalizeFsPath(realPath)}`;
}

/**
 * Deduplicates existing file paths using filesystem-aware identity (realpath +
 * device/inode), optionally excluding a target path that resolves to the same file.
 */
export function deduplicateExistingFilePaths(candidates: string[], excludePath?: string): string[] {
    const seen = new Set<string>();
    if (excludePath && fs.existsSync(excludePath)) {
        seen.add(getExistingFileIdentity(excludePath));
    }
    const unique: string[] = [];
    for (const candidate of candidates) {
        if (!fs.existsSync(candidate)) continue;
        const identity = getExistingFileIdentity(candidate);
        if (seen.has(identity)) continue;
        seen.add(identity);
        unique.push(candidate);
    }
    return unique;
}

function isPathInsideRealUserRoaming(targetPath: string): boolean {
    if (!targetPath) return false;
    try {
        const homeRoaming = path.join(os.homedir(), 'AppData', 'Roaming');
        const targetNorm = normalizeFsPath(targetPath);
        const roamingNorm = normalizeFsPath(homeRoaming);
        return targetNorm === roamingNorm || targetNorm.startsWith(`${roamingNorm}${path.sep}`);
    } catch {
        return false;
    }
}

/**
 * Always returns the canonical per-application userData config path.
 * All writes target ONLY this path.
 */
export function getCanonicalConfigPath(): string {
    return path.join(getUserDataPath(), 'supabase-config.json');
}

function getLegacyConfigCandidates(canonicalPath: string): string[] {
    const appData = process.env.APPDATA || '';
    if (!appData) return [];
    // Tests running inside non-production mode must never touch the user's real OS Roaming folder.
    if (isNonProductionEnvironment() && isPathInsideRealUserRoaming(appData)) {
        return [];
    }
    const canonicalNorm = normalizeFsPath(canonicalPath);
    const rawCandidates = [
        path.join(appData, 'le-soft', 'supabase-config.json'),
        path.join(appData, 'LE-SOFT', 'supabase-config.json'),
        path.join(appData, 'supabase-config.json'),
    ];
    const seen = new Set<string>([canonicalNorm]);
    const unique: string[] = [];
    for (const candidate of rawCandidates) {
        const resolved = path.resolve(candidate);
        const norm = normalizeFsPath(resolved);
        if (seen.has(norm)) continue;
        seen.add(norm);
        unique.push(resolved);
    }
    return unique;
}

function canInspectLegacyConfigs(): boolean {
    if (!isNonProductionEnvironment()) return true;
    return !app?.isPackaged && legacyMigrationTestOverride === true;
}

interface ConfigPathResolution {
    canonicalPath: string;
    readPath: string | null;
    conflict: boolean;
}

function resolveConfigReadSource(): ConfigPathResolution {
    const canonicalPath = getCanonicalConfigPath();
    if (fs.existsSync(canonicalPath)) {
        lastConfigMigrationDiagnostics = {
            status: 'canonical',
            source: 'canonical',
            conflictingCandidateCount: 0,
            detail: 'Using canonical userData configuration.'
        };
        return { canonicalPath, readPath: canonicalPath, conflict: false };
    }

    if (!canInspectLegacyConfigs()) {
        lastConfigMigrationDiagnostics = {
            status: 'none',
            source: 'none',
            conflictingCandidateCount: 0,
            detail: 'No canonical userData configuration present.'
        };
        return { canonicalPath, readPath: null, conflict: false };
    }

    const existingLegacy = deduplicateExistingFilePaths(
        getLegacyConfigCandidates(canonicalPath),
        canonicalPath
    );
    if (existingLegacy.length === 0) {
        lastConfigMigrationDiagnostics = {
            status: 'none',
            source: 'none',
            conflictingCandidateCount: 0,
            detail: 'No canonical or legacy configuration present.'
        };
        return { canonicalPath, readPath: null, conflict: false };
    }

    if (existingLegacy.length === 1) {
        lastConfigMigrationDiagnostics = {
            status: 'legacy_ready',
            source: 'legacy',
            conflictingCandidateCount: 0,
            detail: 'Reading unambiguous legacy configuration (canonical file absent; legacy file preserved read-only).'
        };
        return { canonicalPath, readPath: existingLegacy[0], conflict: false };
    }

    const hashes = new Set<string>();
    for (const candidate of existingLegacy) {
        try {
            const bytes = fs.readFileSync(candidate);
            hashes.add(crypto.createHash('sha256').update(bytes).digest('hex'));
        } catch {
            hashes.add(`unreadable:${normalizeFsPath(candidate)}`);
        }
    }

    if (hashes.size === 1) {
        lastConfigMigrationDiagnostics = {
            status: 'legacy_ready',
            source: 'legacy',
            conflictingCandidateCount: 0,
            detail: 'Reading byte-identical legacy configuration (canonical file absent; legacy files preserved read-only).'
        };
        return { canonicalPath, readPath: existingLegacy[0], conflict: false };
    }

    lastConfigMigrationDiagnostics = {
        status: 'conflict',
        source: 'none',
        conflictingCandidateCount: existingLegacy.length,
        detail: `Detected ${existingLegacy.length} conflicting legacy supabase-config.json candidates; refusing ambiguous fallback.`
    };
    const conflictKey = `conflict:${existingLegacy.length}`;
    if (lastLegacyConflictLogKey !== conflictKey) {
        console.warn(`[SUPABASE] ${lastConfigMigrationDiagnostics.detail}`);
        lastLegacyConflictLogKey = conflictKey;
    }
    return { canonicalPath, readPath: null, conflict: true };
}

/**
 * Explicitly migrates an unambiguous legacy configuration byte-for-byte into the
 * canonical userData path without altering or deleting the source legacy file.
 */
export function migrateLegacyConfigToCanonical(): { migrated: boolean; status: ConfigMigrationStatus; detail: string } {
    const resolution = resolveConfigReadSource();
    if (resolution.conflict) {
        return { migrated: false, status: 'conflict', detail: lastConfigMigrationDiagnostics.detail };
    }
    if (fs.existsSync(resolution.canonicalPath)) {
        return { migrated: false, status: 'canonical', detail: 'Canonical configuration already exists.' };
    }
    if (!resolution.readPath) {
        return { migrated: false, status: 'none', detail: 'No legacy configuration found to migrate.' };
    }
    const rawBytes = fs.readFileSync(resolution.readPath);
    const srcHash = crypto.createHash('sha256').update(rawBytes).digest('hex');
    fs.mkdirSync(path.dirname(resolution.canonicalPath), { recursive: true });
    fs.writeFileSync(resolution.canonicalPath, rawBytes, { mode: 0o600 });
    try { fs.chmodSync(resolution.canonicalPath, 0o600); } catch {}
    const dstHash = crypto.createHash('sha256').update(fs.readFileSync(resolution.canonicalPath)).digest('hex');
    if (srcHash !== dstHash) {
        throw new Error('Legacy configuration byte-for-byte migration verification failed.');
    }
    lastConfigMigrationDiagnostics = {
        status: 'migrated',
        source: 'canonical',
        conflictingCandidateCount: 0,
        detail: 'Migrated unambiguous legacy configuration to canonical userData path byte-for-byte.'
    };
    return { migrated: true, status: 'migrated', detail: lastConfigMigrationDiagnostics.detail };
}

// Secret must be provided at runtime via environment variable or secure config — never hardcoded
const CREDENTIAL_SALT   = 'LE-SOFT-CREDENTIAL-ENCRYPT-SALT-v1-2026';
let nasJwtDecryptWarningLogged = false;
let lastJwtLoadWarnKey: string | null = null;
let lastStorageAuthDiagnosticKey: string | null = null;

function emitJwtLoadWarningOnce(key: string, message: string): void {
    if (lastJwtLoadWarnKey === key) return;
    lastJwtLoadWarnKey = key;
    console.error(message);
}
const JWT_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true });

export type NasJwtStatus =
    | 'valid'
    | 'missing'
    | 'decrypt_failed'
    | 'invalid_format'
    | 'invalid_role'
    | 'expired'
    | 'not_yet_valid';

export interface NasJwtDiagnostics {
    status: NasJwtStatus;
    role: string | null;
    expiresAtIso: string | null;
    detail: string;
}

let lastNasJwtDiagnostics: NasJwtDiagnostics = {
    status: 'missing',
    role: null,
    expiresAtIso: null,
    detail: 'NAS database JWT is not configured.'
};

let lastStorageAuthDiagnostics: NasJwtDiagnostics = { ...lastNasJwtDiagnostics };

export function getNasJwtDiagnostics(): NasJwtDiagnostics {
    return { ...lastNasJwtDiagnostics };
}

export function getNasStorageAuthDiagnostics(): NasJwtDiagnostics {
    return { ...lastStorageAuthDiagnostics };
}

function decodeJwtJsonObjectSegment(segment: string): Record<string, any> | null {
    if (!segment || segment.length % 4 === 1 || !JWT_SEGMENT_RE.test(segment)) {
        return null;
    }
    try {
        const bytes = Buffer.from(segment, 'base64url');
        if (bytes.length === 0) return null;
        const jsonText = utf8FatalDecoder.decode(bytes);
        const parsed = JSON.parse(jsonText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return null;
        }
        return parsed as Record<string, any>;
    } catch {
        return null;
    }
}

/**
 * Validates NAS JWT structure, signing algorithm declaration, role, and time bounds.
 * Cryptographic HS256 signature verification is performed server-side by TrueNAS
 * PostgREST and the NAS Storage Server using their signing secret.
 */
export function validateNasJwtClaims(token: string): NasJwtDiagnostics {
    const clean = String(token || '').trim();
    if (!clean) {
        return { status: 'missing', role: null, expiresAtIso: null, detail: 'NAS database JWT is not configured.' };
    }
    const parts = clean.split('.');
    if (parts.length !== 3 || parts.some(p => !p)) {
        return { status: 'invalid_format', role: null, expiresAtIso: null, detail: 'NAS database credential is not a valid 3-part JWT with a non-empty signature.' };
    }
    if (!JWT_SEGMENT_RE.test(parts[2])) {
        return { status: 'invalid_format', role: null, expiresAtIso: null, detail: 'NAS JWT signature segment contains invalid Base64URL characters.' };
    }
    const hdr = decodeJwtJsonObjectSegment(parts[0]);
    if (!hdr) {
        return { status: 'invalid_format', role: null, expiresAtIso: null, detail: 'Unable to parse NAS JWT header as Base64URL JSON.' };
    }
    if (hdr.alg !== 'HS256') {
        const algLabel = typeof hdr.alg === 'string' && hdr.alg.trim() ? hdr.alg : 'missing';
        return { status: 'invalid_format', role: null, expiresAtIso: null, detail: `NAS JWT signing algorithm must be HS256 (got: ${algLabel}).` };
    }
    const payload = decodeJwtJsonObjectSegment(parts[1]);
    if (!payload) {
        return { status: 'invalid_format', role: null, expiresAtIso: null, detail: 'Unable to parse NAS JWT claims as Base64URL JSON.' };
    }

    const role = typeof payload.role === 'string' ? payload.role : null;
    const rawExp = payload.exp;
    const expMs = typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0 ? rawExp * 1000 : null;
    const expiresAtIso = expMs !== null && Number.isFinite(new Date(expMs).getTime()) ? new Date(expMs).toISOString() : null;

    if (role !== 'nas_authenticated') {
        return { status: 'invalid_role', role, expiresAtIso, detail: `NAS JWT role must be nas_authenticated (got: ${role || 'none'}).` };
    }
    if (expMs === null || expiresAtIso === null) {
        return { status: 'invalid_format', role, expiresAtIso: null, detail: 'NAS JWT must contain a finite numeric exp claim.' };
    }

    const nowMs = Date.now();
    if (payload.nbf !== undefined) {
        if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf) || payload.nbf < 0) {
            return { status: 'invalid_format', role, expiresAtIso, detail: 'NAS JWT nbf claim must be a finite numeric Unix timestamp.' };
        }
        const nbfMs = payload.nbf * 1000;
        const nbfIso = Number.isFinite(new Date(nbfMs).getTime()) ? new Date(nbfMs).toISOString() : null;
        if (!nbfIso) {
            return { status: 'invalid_format', role, expiresAtIso, detail: 'NAS JWT nbf timestamp is out of range.' };
        }
        if (nbfMs > nowMs) {
            return { status: 'not_yet_valid', role, expiresAtIso, detail: `NAS JWT is not yet valid until ${nbfIso}.` };
        }
    }

    if (expMs <= nowMs) {
        return { status: 'expired', role, expiresAtIso, detail: `NAS JWT expired at ${expiresAtIso}.` };
    }
    return {
        status: 'valid',
        role,
        expiresAtIso,
        detail: 'NAS JWT structure and claims validated locally (role: nas_authenticated; signature verified by NAS servers).'
    };
}

/**
 * Development-only repair source for a NAS JWT whose Electron safeStorage
 * envelope was written by an incompatible app context. The local file is
 * gitignored; packaged builds never read it. Once recovered, the value is
 * immediately re-encrypted by this Electron process and saved to config.
 */
function getDevelopmentNasJwtToken(): string {
    if (app?.isPackaged || isNonProductionEnvironment()) return '';
    const candidates = [
        path.join(process.cwd(), '.env.local'),
        path.join(__dirname, '..', '.env.local')
    ];
    for (const candidate of Array.from(new Set(candidates))) {
        try {
            if (!fs.existsSync(candidate)) continue;
            const line = fs.readFileSync(candidate, 'utf8').split(/\r?\n/).find(row => /^\s*NAS_JWT_TOKEN\s*=/.test(row));
            if (!line) continue;
            const value = line.slice(line.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2');
            if (value.split('.').length === 3 && value.length < 16384) return value;
        } catch {}
    }
    return '';
}

/**
 * Resolves a short-lived local-development-only NAS PostgREST JWT supplied in
 * memory by the local PostgREST dev launcher. Strictly restricted to unpackaged
 * `LE_SOFT_ENVIRONMENT=development` targeting loopback endpoints ONLY.
 */
function resolveLocalDevPostgrestJwt(targetNasUrl: string): string {
    if (app?.isPackaged || getRuntimeEnvironment() !== 'development') return '';
    if (!isLoopbackEndpoint(targetNasUrl)) return '';
    const candidate = typeof process.env.LE_LOCAL_DEV_NAS_JWT === 'string'
        ? process.env.LE_LOCAL_DEV_NAS_JWT.trim()
        : '';
    if (!candidate) return '';
    const diag = validateNasJwtClaims(candidate);
    return diag.status === 'valid' ? candidate : '';
}

/**
 * Derives the AES-256 decryption key using PBKDF2.
 * Produces key only when a valid generation secret is provided in the environment.
 */
function deriveCredentialKey(): Buffer | null {
    const secret = process.env.LE_GENERATION_SECRET;
    if (!secret || typeof secret !== 'string' || secret.trim().length === 0) {
        return null;
    }
    return crypto.pbkdf2Sync(
        secret.trim(),
        CREDENTIAL_SALT,
        100_000,   // iterations — must match encrypt-credentials.cjs
        32,        // 32 bytes = 256-bit key
        'sha512'
    );
}

/**
 * Decrypts a single AES-256-GCM encrypted blob.
 * Format: base64( IV[12] + AuthTag[16] + Ciphertext )
 */
function decryptBlob(encryptedBase64: string, key: Buffer): string {
    const buf        = Buffer.from(encryptedBase64, 'base64');
    const iv         = buf.subarray(0, 12);
    const tag        = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const decipher   = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return decipher.update(ciphertext).toString('utf8') + decipher.final('utf8');
}

interface SupabaseConfig {
    url: string;
    anonKey: string;
    serviceRoleKey?: string; // Strictly deprecated & rejected on desktop workstations
    fieldEncryptionKey?: string; // Shared multi-workstation AES-256-GCM master secret (DPAPI protected on disk)
    geminiKey?: string;
    nasUrl?: string;             // legacy Tailscale IP — kept for back-compat
    nasAnonKey?: string;
    nasJwtToken?: string;        // short-lived NAS-authenticated JWT; never shipped in release artifacts
    nasStorageUrl?: string;      // legacy
    nasLocalUrl?: string;        // LAN: http://192.168.1.14:3001
    nasLocalStorageUrl?: string; // LAN: http://192.168.1.14:8081
    nasTunnelUrl?: string;       // Cloudflare Tunnel: https://db.lenas.me
    nasTunnelStorageUrl?: string;// Cloudflare Tunnel: https://storage.lenas.me
    nasEnrollmentUrl?: string;   // Workstation auto-enrollment endpoint (LAN/Tailscale :8085 or https://auth.lenas.me)
    cfAccessClientId?: string;   // Cloudflare Access Service Token — Client ID
    cfAccessClientSecret?: string; // Cloudflare Access Service Token — Client Secret
}

// SECURITY: No credentials are hardcoded here and Supabase service_role keys are
// strictly prohibited on desktop workstations.
const NON_PRODUCTION = isNonProductionEnvironment();
const localNasUrl = 'http://127.0.0.1:3001';
const endpointFromEnvironment = (value: string | undefined, fallback: string): string => {
    if (!value) return fallback;
    return !NON_PRODUCTION || isAllowedNonProductionEndpoint(value) ? value : fallback;
};
const safeConfiguredNasUrl = process.env.NAS_URL && isAllowedNonProductionEndpoint(process.env.NAS_URL)
    ? process.env.NAS_URL
    : '';

const EMPTY_DEFAULTS: SupabaseConfig = {
    url: '',
    anonKey: '',
    nasUrl: NON_PRODUCTION ? (safeConfiguredNasUrl || localNasUrl) : (process.env.NAS_URL || PRODUCTION_TRUENAS_ENDPOINTS.dbDirectUrl),
    nasAnonKey: process.env.NAS_ANON_KEY || 'lesoft-nas',
    nasJwtToken: NON_PRODUCTION && getRuntimeEnvironment() !== 'staging' ? '' : (process.env.NAS_JWT_TOKEN || ''),
    nasStorageUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_STORAGE_URL, 'http://127.0.0.1:8081') : (process.env.NAS_STORAGE_URL || PRODUCTION_TRUENAS_ENDPOINTS.storageDirectUrl),
    nasLocalUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_LOCAL_URL, localNasUrl) : (process.env.NAS_LOCAL_URL || PRODUCTION_TRUENAS_ENDPOINTS.dbLocalUrl),
    nasLocalStorageUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_LOCAL_STORAGE_URL, 'http://127.0.0.1:8081') : (process.env.NAS_LOCAL_STORAGE_URL || PRODUCTION_TRUENAS_ENDPOINTS.storageLocalUrl),
    nasTunnelUrl: NON_PRODUCTION ? (getRuntimeEnvironment() === 'staging' ? endpointFromEnvironment(process.env.NAS_TUNNEL_URL, '') : '') : (process.env.NAS_TUNNEL_URL || PRODUCTION_TRUENAS_ENDPOINTS.dbTunnelUrl),
    nasTunnelStorageUrl: NON_PRODUCTION ? (getRuntimeEnvironment() === 'staging' ? endpointFromEnvironment(process.env.NAS_TUNNEL_STORAGE_URL, '') : '') : (process.env.NAS_TUNNEL_STORAGE_URL || PRODUCTION_TRUENAS_ENDPOINTS.storageTunnelUrl),
    nasEnrollmentUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.LE_WORKSTATION_ENROLLMENT_URL, '') : (process.env.LE_WORKSTATION_ENROLLMENT_URL || ''),
    fieldEncryptionKey: process.env.LE_FIELD_ENCRYPTION_KEY || '',
    cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID || '',
    cfAccessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET || ''
};
const clientPlaceholderKey = NON_PRODUCTION ? 'local-development-key' : 'lesoft-nas';

export function loadConfig(): SupabaseConfig {
    const resolution = resolveConfigReadSource();
    const canonicalPath = resolution.canonicalPath;
    let activeReadPath = resolution.readPath;
    try {
        if (resolution.conflict) {
            lastNasJwtDiagnostics = {
                status: 'missing',
                role: null,
                expiresAtIso: null,
                detail: 'Conflicting legacy configuration files detected; refusing ambiguous fallback.'
            };
            return { ...EMPTY_DEFAULTS, nasJwtToken: '' };
        }
        if (!activeReadPath) {
            if (isNonProductionEnvironment()) {
                const devJwt = resolveLocalDevPostgrestJwt(EMPTY_DEFAULTS.nasUrl || '');
                const resolvedCfg: SupabaseConfig = devJwt
                    ? { ...EMPTY_DEFAULTS, nasJwtToken: devJwt }
                    : EMPTY_DEFAULTS;
                lastNasJwtDiagnostics = validateNasJwtClaims(resolvedCfg.nasJwtToken || '');
                return resolvedCfg;
            }
            // Option B: If machine already has an active license, auto-bootstrap public client configuration
            try {
                const lic = isLicensed();
                if (lic.valid) {
                    bootstrapPublicClientConfig();
                }
            } catch (licErr) {
                console.warn('[SUPABASE] License check during config load:', licErr);
            }

            // Legacy backward-compatibility path: if LE_GENERATION_SECRET is provided in dev environment
            if (!fs.existsSync(canonicalPath)) {
                try {
                    const key = deriveCredentialKey();
                    if (key) {
                        const url = decryptBlob(ENCRYPTED_URL, key);
                        const anonKey = decryptBlob(ENCRYPTED_ANON_KEY, key);
                        if (url.startsWith('https://') && anonKey.startsWith('eyJ')) {
                            const autoCfg: SupabaseConfig = { ...EMPTY_DEFAULTS, url, anonKey };
                            fs.mkdirSync(path.dirname(canonicalPath), { recursive: true });
                            fs.writeFileSync(canonicalPath, JSON.stringify(autoCfg, null, 2), { encoding: 'utf-8', mode: 0o600 });
                            console.log('[SUPABASE] Auto-configured credentials from embedded encrypted store.');
                            return autoCfg;
                        }
                    }
                } catch (err) {
                    console.warn('[SUPABASE] Could not auto-decrypt embedded credentials:', err);
                }
            }
            if (fs.existsSync(canonicalPath)) {
                activeReadPath = canonicalPath;
            }
        }
        if (activeReadPath && fs.existsSync(activeReadPath)) {
            const raw = fs.readFileSync(activeReadPath, 'utf-8');
            const parsed = JSON.parse(raw);
            const cfg: SupabaseConfig = { ...EMPTY_DEFAULTS, ...parsed };

            // Refuse copied/old production endpoints in dev, testing, and staging.
            try {
                assertNonProductionEndpoints({
                    supabaseUrl: cfg.url,
                    nasUrl: cfg.nasUrl,
                    nasStorageUrl: cfg.nasStorageUrl,
                    nasLocalUrl: cfg.nasLocalUrl,
                    nasLocalStorageUrl: cfg.nasLocalStorageUrl,
                    nasTunnelUrl: cfg.nasTunnelUrl,
                    nasTunnelStorageUrl: cfg.nasTunnelStorageUrl,
                });
            } catch (error: any) {
                console.error('[SUPABASE] Ignoring production endpoint configuration in non-production runtime:', error.message);
                return EMPTY_DEFAULTS;
            }

            let needsMigration = false;

            // Never decrypt or return desktop service_role keys (strip legacy entries cleanly)
            if ('serviceRoleKey' in cfg) {
                console.warn('[SUPABASE] Ignoring legacy desktop serviceRoleKey entry (prohibited on workstation clients).');
                delete (cfg as any).serviceRoleKey;
            }

            // Decrypt or migrate cfAccessClientSecret (Privileged)
            if (cfg.cfAccessClientSecret) {
                if (cfg.cfAccessClientSecret.startsWith('enc:v1:safeStorage:')) {
                    try {
                        cfg.cfAccessClientSecret = decryptPrivilegedSecret(cfg.cfAccessClientSecret);
                    } catch (err) {
                        console.error('[SUPABASE] Failed to decrypt cfAccessClientSecret:', err);
                        cfg.cfAccessClientSecret = '';
                    }
                } else if (cfg.cfAccessClientSecret.startsWith('enc:v1:fallback:')) {
                    console.error('[SUPABASE] Security policy violation: cfAccessClientSecret cannot use fallback storage. Refusing to load.');
                    cfg.cfAccessClientSecret = '';
                } else {
                    if (isSafeStorageAvailable()) {
                        try {
                            const enc = encryptPrivilegedSecret(cfg.cfAccessClientSecret);
                            parsed.cfAccessClientSecret = enc;
                            needsMigration = true;
                        } catch {}
                    } else {
                        console.warn('[SUPABASE] safeStorage is unavailable; refusing to load plaintext cfAccessClientSecret');
                        cfg.cfAccessClientSecret = '';
                    }
                }
            }

            // Decrypt or migrate the NAS bearer token (Privileged — never expose to renderer).
            if (cfg.nasJwtToken) {
                if (cfg.nasJwtToken.startsWith('enc:v1:safeStorage:')) {
                    try {
                        const decryptedToken = decryptPrivilegedSecret(cfg.nasJwtToken);
                        const diag = validateNasJwtClaims(decryptedToken);
                        lastNasJwtDiagnostics = diag;
                        if (diag.status === 'valid') {
                            cfg.nasJwtToken = decryptedToken;
                            lastJwtLoadWarnKey = null;
                        } else {
                            emitJwtLoadWarningOnce(`${diag.status}|${diag.detail}`, `[SUPABASE] NAS JWT rejected (${diag.status}): ${diag.detail}`);
                            cfg.nasJwtToken = '';
                        }
                    } catch (err) {
                        lastNasJwtDiagnostics = {
                            status: 'decrypt_failed',
                            role: null,
                            expiresAtIso: null,
                            detail: 'Electron safeStorage failed to decrypt the stored NAS JWT.'
                        };
                        const recoveredToken = getDevelopmentNasJwtToken();
                        if (recoveredToken && isSafeStorageAvailable()) {
                            const recDiag = validateNasJwtClaims(recoveredToken);
                            if (recDiag.status === 'valid') {
                                try {
                                    const encrypted = encryptPrivilegedSecret(recoveredToken);
                                    if (decryptPrivilegedSecret(encrypted) === recoveredToken) {
                                        cfg.nasJwtToken = recoveredToken;
                                        parsed.nasJwtToken = encrypted;
                                        needsMigration = true;
                                        lastNasJwtDiagnostics = recDiag;
                                        if (!nasJwtDecryptWarningLogged) console.warn('[SUPABASE] Recovered and re-encrypted the NAS database credential for this development install.');
                                    } else {
                                        cfg.nasJwtToken = '';
                                    }
                                } catch {
                                    cfg.nasJwtToken = recoveredToken;
                                    lastNasJwtDiagnostics = recDiag;
                                }
                            } else {
                                cfg.nasJwtToken = '';
                                lastNasJwtDiagnostics = recDiag;
                            }
                        } else {
                            cfg.nasJwtToken = '';
                            emitJwtLoadWarningOnce('decrypt_failed', '[SUPABASE] NAS database credential cannot be decrypted; re-enter it in Database & API settings.');
                        }
                        nasJwtDecryptWarningLogged = true;
                    }
                } else if (cfg.nasJwtToken.startsWith('enc:v1:fallback:')) {
                    lastNasJwtDiagnostics = {
                        status: 'decrypt_failed',
                        role: null,
                        expiresAtIso: null,
                        detail: 'Refused NAS JWT stored with fallback encryption rather than OS safeStorage.'
                    };
                    emitJwtLoadWarningOnce('fallback_refused', '[SUPABASE] Refusing NAS JWT token stored without OS-backed encryption.');
                    cfg.nasJwtToken = '';
                } else if (isSafeStorageAvailable()) {
                    const plainDiag = validateNasJwtClaims(cfg.nasJwtToken);
                    lastNasJwtDiagnostics = plainDiag;
                    if (plainDiag.status === 'valid') {
                        try {
                            const encrypted = encryptPrivilegedSecret(cfg.nasJwtToken);
                            if (decryptPrivilegedSecret(encrypted) === cfg.nasJwtToken) {
                                parsed.nasJwtToken = encrypted;
                                needsMigration = true;
                            } else {
                                cfg.nasJwtToken = '';
                                lastNasJwtDiagnostics = { status: 'decrypt_failed', role: null, expiresAtIso: null, detail: 'OS safeStorage round-trip check failed.' };
                            }
                        } catch {
                            cfg.nasJwtToken = '';
                            lastNasJwtDiagnostics = { status: 'decrypt_failed', role: null, expiresAtIso: null, detail: 'OS safeStorage encryption failed.' };
                        }
                    } else {
                        cfg.nasJwtToken = '';
                    }
                } else {
                    lastNasJwtDiagnostics = {
                        status: 'decrypt_failed',
                        role: null,
                        expiresAtIso: null,
                        detail: 'OS safeStorage unavailable; refused plaintext NAS JWT.'
                    };
                    console.warn('[SUPABASE] Refusing to load a plaintext NAS JWT token without OS-backed encryption.');
                    cfg.nasJwtToken = '';
                }
            } else {
                const devJwt = resolveLocalDevPostgrestJwt(cfg.nasUrl || '');
                if (devJwt) {
                    cfg.nasJwtToken = devJwt;
                    lastNasJwtDiagnostics = validateNasJwtClaims(devJwt);
                } else {
                    lastNasJwtDiagnostics = {
                        status: 'missing',
                        role: null,
                        expiresAtIso: null,
                        detail: 'NAS database JWT is not configured.'
                    };
                }
            }

            // Decrypt or migrate cfAccessClientId
            if (cfg.cfAccessClientId) {
                if (cfg.cfAccessClientId.startsWith('enc:v1:')) {
                    try {
                        cfg.cfAccessClientId = decryptStandardSecret(cfg.cfAccessClientId);
                    } catch {
                        cfg.cfAccessClientId = '';
                    }
                } else {
                    try {
                        const enc = encryptStandardSecret(cfg.cfAccessClientId);
                        parsed.cfAccessClientId = enc;
                        needsMigration = true;
                    } catch {}
                }
            }

            // Decrypt or migrate fieldEncryptionKey (DPAPI-protected in Electron; migrated to safeStorage when available)
            if (cfg.fieldEncryptionKey) {
                if (cfg.fieldEncryptionKey.startsWith('enc:v1:safeStorage:')) {
                    try {
                        cfg.fieldEncryptionKey = decryptStandardSecret(cfg.fieldEncryptionKey);
                    } catch (err) {
                        console.error('[SUPABASE] Failed to decrypt fieldEncryptionKey:', err);
                        cfg.fieldEncryptionKey = '';
                    }
                } else if (cfg.fieldEncryptionKey.startsWith('enc:v1:')) {
                    try {
                        const decryptedFieldKey = decryptStandardSecret(cfg.fieldEncryptionKey);
                        cfg.fieldEncryptionKey = decryptedFieldKey;
                        if (isSafeStorageAvailable()) {
                            parsed.fieldEncryptionKey = encryptStandardSecret(decryptedFieldKey);
                            needsMigration = true;
                        }
                    } catch (err) {
                        console.error('[SUPABASE] Failed to decrypt fallback fieldEncryptionKey:', err);
                        cfg.fieldEncryptionKey = '';
                    }
                } else if (isSafeStorageAvailable()) {
                    try {
                        const enc = encryptStandardSecret(cfg.fieldEncryptionKey);
                        parsed.fieldEncryptionKey = enc;
                        needsMigration = true;
                    } catch {
                        cfg.fieldEncryptionKey = '';
                    }
                } else if (!isNonProductionEnvironment()) {
                    console.warn('[SUPABASE] safeStorage unavailable; refusing to load plaintext fieldEncryptionKey in production.');
                    cfg.fieldEncryptionKey = '';
                } else {
                    try {
                        const enc = encryptStandardSecret(cfg.fieldEncryptionKey);
                        parsed.fieldEncryptionKey = enc;
                        needsMigration = true;
                    } catch {}
                }
            }

            // Decrypt or migrate geminiKey
            if ((cfg as any).geminiKey) {
                if ((cfg as any).geminiKey.startsWith('enc:v1:')) {
                    try {
                        (cfg as any).geminiKey = decryptStandardSecret((cfg as any).geminiKey);
                    } catch {
                        (cfg as any).geminiKey = '';
                    }
                } else {
                    try {
                        const enc = encryptStandardSecret((cfg as any).geminiKey);
                        parsed.geminiKey = enc;
                        needsMigration = true;
                    } catch {}
                }
            }

            // Always write migrated credentials strictly to canonicalPath; never overwrite legacy sibling files.
            if (needsMigration) {
                try {
                    fs.mkdirSync(path.dirname(canonicalPath), { recursive: true });
                    fs.writeFileSync(canonicalPath, JSON.stringify(parsed, null, 2), { encoding: 'utf-8', mode: 0o600 });
                    try { fs.chmodSync(canonicalPath, 0o600); } catch {}
                    if (activeReadPath !== canonicalPath) {
                        lastConfigMigrationDiagnostics = {
                            status: 'migrated',
                            source: 'canonical',
                            conflictingCandidateCount: 0,
                            detail: 'Migrated legacy configuration and upgraded plaintext credentials to canonical userData path.'
                        };
                    }
                    console.log('[SUPABASE] Migrated plaintext privileged credentials to encrypted safeStorage.');
                } catch (e) {
                    console.warn('[SUPABASE] Failed to write back migrated credentials:', e);
                }
            }

            // Never load or fall back to any desktop service_role key
            delete (cfg as any).serviceRoleKey;
            if (!cfg.cfAccessClientId && EMPTY_DEFAULTS.cfAccessClientId) cfg.cfAccessClientId = EMPTY_DEFAULTS.cfAccessClientId;
            if (!cfg.cfAccessClientSecret && EMPTY_DEFAULTS.cfAccessClientSecret) cfg.cfAccessClientSecret = EMPTY_DEFAULTS.cfAccessClientSecret;
            if (!cfg.nasJwtToken && EMPTY_DEFAULTS.nasJwtToken) {
                const envDiag = validateNasJwtClaims(EMPTY_DEFAULTS.nasJwtToken);
                if (envDiag.status === 'valid') {
                    cfg.nasJwtToken = EMPTY_DEFAULTS.nasJwtToken;
                    lastNasJwtDiagnostics = envDiag;
                }
            }
            if (!cfg.nasTunnelUrl) cfg.nasTunnelUrl = EMPTY_DEFAULTS.nasTunnelUrl;
            if (!cfg.nasTunnelStorageUrl) cfg.nasTunnelStorageUrl = EMPTY_DEFAULTS.nasTunnelStorageUrl;
            if (cfg.nasLocalUrl === 'http://100.88.85.6:3001') cfg.nasLocalUrl = 'http://192.168.1.14:3001';
            // Sanitize legacy Supabase Cloud project URLs out of loaded runtime config
            if (cfg.url && cfg.url.toLowerCase().includes('.supabase.co')) {
                cfg.url = '';
                cfg.anonKey = '';
            }
            return cfg;
        }
    } catch (e) {
        console.warn('[SUPABASE] Could not load config file:', e);
    }
    // No config found — caller should redirect to /setup
    lastNasJwtDiagnostics = validateNasJwtClaims(EMPTY_DEFAULTS.nasJwtToken || '');
    return EMPTY_DEFAULTS;
}

/**
 * Returns true if a valid Supabase config exists on disk.
 * Used by main.ts to decide whether to show the Setup screen on first launch.
 */
export function hasSupabaseConfig(): boolean {
    try {
        const resolution = resolveConfigReadSource();
        if (!resolution.readPath) {
            return false;
        }
        const cfg = loadConfig();
        return Boolean(cfg.nasJwtToken || cfg.nasUrl || cfg.nasTunnelUrl || cfg.nasLocalUrl);
    } catch {
        return false;
    }
}

function resolveSecretFieldForDisk(options: {
    fieldName: string;
    incomingValue: string | undefined;
    existingRawValue: unknown;
    decryptedFallback: string | undefined;
    mode: 'privileged' | 'standard';
    rejectPreWrappedError: string;
    validatePlaintext?: (plain: string) => void;
    verifyRoundTrip?: boolean;
}): string | undefined {
    const {
        fieldName,
        incomingValue,
        existingRawValue,
        decryptedFallback,
        mode,
        rejectPreWrappedError,
        validatePlaintext,
        verifyRoundTrip,
    } = options;

    const encryptFn = mode === 'privileged' ? encryptPrivilegedSecret : encryptStandardSecret;
    const decryptFn = mode === 'privileged' ? decryptPrivilegedSecret : decryptStandardSecret;

    if (incomingValue === undefined) {
        if (typeof existingRawValue === 'string' && existingRawValue.length > 0 && existingRawValue.startsWith('enc:v1:')) {
            return existingRawValue;
        }
        if (decryptedFallback && decryptedFallback.trim()) {
            const plainFallback = decryptedFallback.trim();
            if (!plainFallback.startsWith('enc:v1:')) {
                return encryptFn(plainFallback);
            }
            return plainFallback;
        }
        return typeof existingRawValue === 'string' ? existingRawValue : undefined;
    }

    const trimmed = incomingValue.trim();
    if (!trimmed) {
        return '';
    }
    if (trimmed.startsWith('enc:v1:')) {
        throw new Error(rejectPreWrappedError);
    }
    if (validatePlaintext) {
        validatePlaintext(trimmed);
    }
    const encrypted = encryptFn(trimmed);
    if (verifyRoundTrip && decryptFn(encrypted) !== trimmed) {
        throw new Error(`OS safeStorage round-trip decryption verification failed for ${fieldName}.`);
    }
    return encrypted;
}

export function saveSupabaseConfig(config: Partial<SupabaseConfig>): void {
    const resolution = resolveConfigReadSource();
    const canonicalPath = resolution.canonicalPath;
    let existingRaw: Record<string, any> = {};
    const existingRawSource = fs.existsSync(canonicalPath)
        ? canonicalPath
        : (!resolution.conflict && resolution.readPath && fs.existsSync(resolution.readPath) ? resolution.readPath : null);
    try {
        if (existingRawSource) {
            existingRaw = JSON.parse(fs.readFileSync(existingRawSource, 'utf-8')) || {};
        }
    } catch {}

    // Merge with existing decrypted config so partial saves never wipe other keys
    const existing = loadConfig();
    const merged = { ...existing, ...config };
    assertNonProductionEndpoints({
        supabaseUrl: merged.url,
        nasUrl: merged.nasUrl,
        nasStorageUrl: merged.nasStorageUrl,
        nasLocalUrl: merged.nasLocalUrl,
        nasLocalStorageUrl: merged.nasLocalStorageUrl,
        nasTunnelUrl: merged.nasTunnelUrl,
        nasTunnelStorageUrl: merged.nasTunnelStorageUrl,
    });

    if (config.serviceRoleKey !== undefined && String(config.serviceRoleKey).trim().length > 0) {
        throw new Error('Supabase service_role keys are prohibited in desktop configuration.');
    }

    // Prepare disk payload writing strictly to canonicalPath and preserving untouched encrypted secrets byte-for-byte
    const diskPayload: Record<string, any> = { ...merged };
    delete diskPayload.serviceRoleKey;

    const nextCfSecret = resolveSecretFieldForDisk({
        fieldName: 'cfAccessClientSecret',
        incomingValue: config.cfAccessClientSecret,
        existingRawValue: existingRaw.cfAccessClientSecret,
        decryptedFallback: existing.cfAccessClientSecret,
        mode: 'privileged',
        rejectPreWrappedError: 'cfAccessClientSecret must be provided as plaintext for OS safeStorage encryption.',
    });
    if (nextCfSecret !== undefined) diskPayload.cfAccessClientSecret = nextCfSecret;

    const nextNasJwt = resolveSecretFieldForDisk({
        fieldName: 'nasJwtToken',
        incomingValue: config.nasJwtToken,
        existingRawValue: existingRaw.nasJwtToken,
        decryptedFallback: existing.nasJwtToken,
        mode: 'privileged',
        rejectPreWrappedError: 'Refusing pre-wrapped enc:v1 token payload; provide raw JWT for native safeStorage encryption.',
        validatePlaintext: (plainJwt) => {
            const diag = validateNasJwtClaims(plainJwt);
            if (diag.status !== 'valid') {
                throw new Error(`Invalid NAS JWT: ${diag.detail}`);
            }
        },
        verifyRoundTrip: true,
    });
    if (nextNasJwt !== undefined) diskPayload.nasJwtToken = nextNasJwt;

    const nextCfClientId = resolveSecretFieldForDisk({
        fieldName: 'cfAccessClientId',
        incomingValue: config.cfAccessClientId,
        existingRawValue: existingRaw.cfAccessClientId,
        decryptedFallback: existing.cfAccessClientId,
        mode: 'standard',
        rejectPreWrappedError: 'cfAccessClientId must be provided as plaintext for OS safeStorage encryption.',
    });
    if (nextCfClientId !== undefined) diskPayload.cfAccessClientId = nextCfClientId;

    const nextGeminiKey = resolveSecretFieldForDisk({
        fieldName: 'geminiKey',
        incomingValue: config.geminiKey,
        existingRawValue: existingRaw.geminiKey,
        decryptedFallback: existing.geminiKey,
        mode: 'standard',
        rejectPreWrappedError: 'geminiKey must be provided as plaintext for encryption.',
    });
    if (nextGeminiKey !== undefined) diskPayload.geminiKey = nextGeminiKey;

    const nextFieldEncryptionKey = resolveSecretFieldForDisk({
        fieldName: 'fieldEncryptionKey',
        incomingValue: config.fieldEncryptionKey,
        existingRawValue: existingRaw.fieldEncryptionKey,
        decryptedFallback: existing.fieldEncryptionKey,
        mode: !isNonProductionEnvironment() || isSafeStorageAvailable() ? 'privileged' : 'standard',
        rejectPreWrappedError: 'fieldEncryptionKey must be provided as plaintext for secure storage encryption.',
        verifyRoundTrip: true,
    });
    if (nextFieldEncryptionKey !== undefined) diskPayload.fieldEncryptionKey = nextFieldEncryptionKey;

    fs.mkdirSync(path.dirname(canonicalPath), { recursive: true });
    fs.writeFileSync(canonicalPath, JSON.stringify(diskPayload, null, 2), { encoding: 'utf-8', mode: 0o600 });
    try { fs.chmodSync(canonicalPath, 0o600); } catch {}
    lastStorageAuthDiagnosticKey = null;
    lastJwtLoadWarnKey = null;
    nasJwtDecryptWarningLogged = false;
    console.log('[SUPABASE] Config saved securely to', canonicalPath);
    
    // Automatically refresh in-memory clients and shared field encryption keys
    refreshEncryptionKeyIfInitialized();
    reinitSupabaseClients();
}

/**
 * Bootstraps public Supabase client configuration for fresh or missing setups.
 * Implements Option B: Separates public Supabase client configuration from the
 * developer-only license-generation secret (LE_GENERATION_SECRET).
 *
 * Safe for customer builds:
 * - Uses only the public project URL and anon JWT key.
 * - Does NOT require LE_GENERATION_SECRET, private signing keys, or privileged credentials.
 * - Preserves any existing valid configuration.
 */
export function bootstrapPublicClientConfig(): boolean {
    // Supabase Cloud public client bootstrap is decommissioned.
    // Workstations must never auto-provision remote Supabase credentials.
    return false;
}

/**
 * Decrypts the embedded Supabase URL and anon key from credentials.ts and
 * saves them to the userData config file.
 *
 * Retained for backward compatibility with existing developer/legacy setups.
 * Fresh customer installations use bootstrapPublicClientConfig() instead,
 * eliminating any customer requirement for LE_GENERATION_SECRET.
 *
 * @returns true if decryption succeeded and config was saved, false on error
 */
export function decryptEmbeddedCredentials(): boolean {
    if (isNonProductionEnvironment()) return false;
    return bootstrapPublicClientConfig();
}


// ─────────────────────────────────────────────────────────────────────────────
// Client singletons — dynamic and refreshable on-the-fly
// ─────────────────────────────────────────────────────────────────────────────
// ─── Clients & Failover Logic ──────────────────────────────────────────────
export const failoverEngine = DatabaseFailoverEngine.getInstance();
export let dbReadyPromise: Promise<boolean> | null = null;

export let supabaseAdmin: SupabaseClient | null = null;
export let nasClient: SupabaseClient | null = null;
export let supabaseClient: SupabaseClient | null = null;
export let authClient: SupabaseClient | null = null;
let makeCloudGateway: MakeCloudGatewayClient | null = null;
export let isNasOnline = false;
export let connectionState: 'supabase' | 'nas_local' | 'nas_tunnel' | 'nas_public' | 'offline' = 'supabase';
export let activeNasUrl: string | null = null;

/**
 * Safely inspects the JWT issuer from an Authorization header without printing or leaking token contents.
 * Used for safe diagnostic telemetry.
 */
export function inspectJwtIssuerSafely(authHeader: string | null | undefined): { present: boolean; issuer: string } {
    if (!authHeader || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
        return { present: false, issuer: 'none' };
    }
    try {
        const token = authHeader.slice(7).trim();
        const parts = token.split('.');
        if (parts.length === 3) {
            const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
            const payload = JSON.parse(payloadJson);
            return { present: true, issuer: payload.iss || 'unknown' };
        }
    } catch {}
    return { present: true, issuer: 'unparseable' };
}

/**
 * Returns the canonical Supabase Auth client.
 * Guarantees all authentication and session lifecycle operations communicate
 * strictly with Supabase Cloud GoTrue, never NAS PostgREST.
 */
export function getAuthClient(): SupabaseClient {
    throw new Error('[AUTH] Supabase Auth is decommissioned; authenticate via TrueNAS PostgREST erp_authenticate_operator.');
}

// Proxy wrapper for the default export/standard client so external modules
// always reference the authoritative active NAS client determined by failoverEngine.
export const supabase = new Proxy({} as SupabaseClient, {
    get(_target, prop) {
        if (prop === 'auth') {
            return {
                getSession: async () => ({ data: { session: null }, error: new Error('Supabase Auth is decommissioned.') }),
                signInWithPassword: async () => ({ data: { user: null, session: null }, error: new Error('Supabase Auth is decommissioned.') }),
                signOut: async () => ({ error: null }),
            };
        }
        if (prop === 'channel') {
            return () => ({
                on() { return this; },
                subscribe() { return this; },
                send: async () => 'error',
                unsubscribe: async () => 'ok',
            });
        }
        if (prop === 'removeChannel') {
            return async () => 'ok';
        }
        if (prop === 'from') {
            return (table: string, ...args: any[]) => {
                const active = failoverEngine.getActiveQueryClient(table);
                const builder = (active as any).from(table, ...args);
                return typeof table === 'string' && table.startsWith('make_')
                    ? createFailoverAwareQueryProxy(table, builder, failoverEngine)
                    : builder;
            };
        }
        const active = failoverEngine.getActiveClient();
        return Reflect.get(active, prop, active);
    }
});

export function getDbClients(): {
    nas: SupabaseClient | null;
    supabase: SupabaseClient | null;
    active: SupabaseClient;
} {
    const status = failoverEngine.getStatus();
    isNasOnline = status.isNasReachable;
    connectionState = status.connectionTier;
    activeNasUrl = status.activeNasUrl;
    return {
        nas: nasClient,
        supabase: null,
        active: failoverEngine.getActiveClient()
    };
}

export { isApprovedCloudflareTunnelUrl, isApprovedCloudflareDbTunnelUrl };

export function getCfAccessHeaders(targetUrl?: string, kind: 'storage' | 'db' | 'any' = 'storage'): Record<string, string> {
    if (targetUrl !== undefined && !isApprovedCloudflareTunnelUrl(targetUrl, kind)) {
        return {};
    }
    try {
        const config = loadConfig();
        const headers: Record<string, string> = {};
        if (config.cfAccessClientId && config.cfAccessClientSecret) {
            headers['CF-Access-Client-Id']     = config.cfAccessClientId;
            headers['CF-Access-Client-Secret'] = config.cfAccessClientSecret;
        }
        return headers;
    } catch {
        return {};
    }
}

export function getApprovedCfAccessHeaders(
    targetUrl: string,
    kind: 'storage' | 'db' | 'any' = 'storage'
): Record<string, string> {
    return getCfAccessHeaders(targetUrl, kind);
}

function emitStorageAuthDiagnosticOnce(diag: NasJwtDiagnostics): void {
    const key = `${diag.status}|${diag.expiresAtIso || ''}|${diag.detail}`;
    if (lastStorageAuthDiagnosticKey === key) {
        return;
    }
    lastStorageAuthDiagnosticKey = key;
    if (diag.status === 'valid') {
        console.info(
            `[NAS:STORAGE:AUTH] Storage authentication ready (status: valid, role: nas_authenticated${diag.expiresAtIso ? `, expires: ${diag.expiresAtIso}` : ''}).`
        );
    } else {
        console.warn(`[NAS:STORAGE:AUTH] Refusing NAS storage Authorization header (status: ${diag.status}): ${diag.detail}`);
    }
}

/** Returns the server-side NAS storage bearer header without exposing it to renderer code. */
export function getNasStorageAuthHeaders(): Record<string, string> {
    try {
        const cfg = loadConfig();
        const diag = cfg.nasJwtToken ? validateNasJwtClaims(cfg.nasJwtToken) : getNasJwtDiagnostics();
        lastStorageAuthDiagnostics = { ...diag };
        lastNasJwtDiagnostics = { ...diag };
        emitStorageAuthDiagnosticOnce(diag);
        if (diag.status === 'valid' && cfg.nasJwtToken) {
            return { Authorization: `Bearer ${cfg.nasJwtToken}` };
        }
        return {};
    } catch {
        const errDiag: NasJwtDiagnostics = {
            status: 'decrypt_failed',
            role: null,
            expiresAtIso: null,
            detail: 'Unable to load or decrypt NAS storage authentication credential.'
        };
        lastStorageAuthDiagnostics = errDiag;
        lastNasJwtDiagnostics = errDiag;
        emitStorageAuthDiagnosticOnce(errDiag);
        return {};
    }
}

export function getNasStorageUrl(): string | null {
    try {
        const config = loadConfig();
        
        // Tier 1: Local LAN storage
        if (connectionState === 'nas_local') {
            return config.nasLocalStorageUrl || (NON_PRODUCTION ? 'http://127.0.0.1:8081' : 'http://192.168.1.14:8081');
        }
        // Tier 2: Cloudflare Tunnel storage
        if (connectionState === 'nas_tunnel') {
            return config.nasTunnelStorageUrl || (NON_PRODUCTION ? null : 'https://storage.lenas.me');
        }
        // Legacy Tailscale fallback (nas_public)
        if (connectionState === 'nas_public') {
            return config.nasStorageUrl || config.nasUrl?.replace(':3001', ':8081') || (NON_PRODUCTION ? 'http://127.0.0.1:8081' : 'http://100.88.85.6:8081');
        }
        // Fallback: If NAS is configured, prefer tunnel or local LAN storage
        return config.nasTunnelStorageUrl || config.nasLocalStorageUrl || config.nasStorageUrl || (NON_PRODUCTION ? 'http://127.0.0.1:8081' : 'https://storage.lenas.me');
    } catch {
        return null;
    }
}

function recreateNasClient(url: string) {
    try {
        const config = loadConfig();
        const cfHeaders = isApprovedCloudflareDbTunnelUrl(url) ? getApprovedCfAccessHeaders(url, 'db') : {};

        const nasFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            let reqUrl = typeof input === 'string' ? input : input.toString();
            let relativePath = '';
            try {
                const parsed = new URL(reqUrl);
                relativePath = parsed.pathname + parsed.search;
            } catch {
                relativePath = reqUrl;
            }

            // nasFetch is exclusively a DATABASE transport for TrueNAS PostgREST.
            // Reject any legacy Supabase Auth (/auth/v1/*) request without contacting the cloud.
            if (relativePath.includes('/auth/v1/')) {
                console.warn(`[NAS:FETCH:AUTH_BLOCKED] Rejected legacy /auth/v1/ call to '${relativePath}' because Supabase Auth is decommissioned.`);
                return new Response(
                    JSON.stringify({ code: 'SUPABASE_AUTH_DECOMMISSIONED', message: 'Supabase Auth is decommissioned; authenticate via TrueNAS PostgREST RPC erp_authenticate_operator.' }),
                    { status: 410, statusText: 'Gone', headers: { 'Content-Type': 'application/json' } }
                );
            }

            // PostgREST URL path normalization for NAS database queries
            let nasTargetUrl = reqUrl;
            if (nasTargetUrl.includes('/rest/v1/')) {
                nasTargetUrl = nasTargetUrl.replace('/rest/v1/', '/');
            }

            const method = (init?.method || 'GET').toUpperCase();
            const isRead = method === 'GET' || method === 'HEAD';
            const headers = new Headers(init?.headers);
            for (const [k, v] of Object.entries(cfHeaders)) {
                headers.set(k, v);
            }
            if (['POST', 'PATCH', 'PUT'].includes(method) && !headers.has('Content-Type')) {
                headers.set('Content-Type', 'application/json');
            }

            // FAIL CLOSED: Never substitute anonymous nasDbKey when NAS JWT is missing, undecryptable, invalid-role, or expired.
            // Return an immediate local 401 JSON Response so postgrest-js returns { error } in 0ms without retrying or hitting the network.
            const nasDbKey = config.nasAnonKey || config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY);
            headers.set('apikey', nasDbKey);
            const liveDiag = config.nasJwtToken ? validateNasJwtClaims(config.nasJwtToken) : getNasJwtDiagnostics();
            if (!config.nasJwtToken || liveDiag.status !== 'valid') {
                lastNasJwtDiagnostics = liveDiag;
                const authMsg = `Database authorization rejected: NAS database credential ${liveDiag.status} (${liveDiag.detail})`;
                const authErr = new Error(authMsg);
                failoverEngine.recordNasAuthorizationFailure(authErr);
                return new Response(
                    JSON.stringify({ code: 'PGRST301', message: authMsg, details: null, hint: 'Configure a valid nas_authenticated JWT in Settings > Database & API.' }),
                    { status: 401, statusText: 'Unauthorized', headers: { 'Content-Type': 'application/json' } }
                );
            }
            headers.set('Authorization', `Bearer ${config.nasJwtToken}`);

            // Bounded 6000ms timeout for NAS requests to accommodate Tailscale WAN latency
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000);
            const onUpstreamAbort = () => controller.abort();

            if (init?.signal) {
                if (init.signal.aborted) {
                    controller.abort();
                } else {
                    init.signal.addEventListener('abort', onUpstreamAbort, { once: true });
                }
            }

            const mergedInit: RequestInit = {
                ...init,
                headers,
                signal: controller.signal
            };

            const t0 = Date.now();
            try {
                const resp = await fetch(nasTargetUrl, mergedInit);

                const contentType = resp.headers.get('content-type') || '';
                const isHtmlBlock = contentType.includes('text/html');
                const isAuthBlocked = resp.status === 401 || resp.status === 403;
                const isServerError = resp.status >= 500;

                if (!isHtmlBlock && !isAuthBlocked && !isServerError) {
                    failoverEngine.recordNasSuccess(Date.now() - t0);
                    return resp;
                }

                const isOperatorCredentialRpc =
                    relativePath.includes('/rpc/erp_authenticate_operator') ||
                    relativePath.includes('/rpc/erp_verify_admin_password');
                const isCloudflareAccessBlock = Boolean(
                    resp.headers.get('cf-access-aud') ||
                    resp.headers.get('cf-access-domain') ||
                    resp.headers.get('cf-mitigated')
                );
                if (isAuthBlocked && isCloudflareAccessBlock) {
                    const cfErrMsg = `Cloudflare Access denied workstation access (${resp.status} ${resp.statusText}). Verify CF-Access-Client-Id and CF-Access-Client-Secret.`;
                    failoverEngine.recordNasAuthorizationFailure(new Error(cfErrMsg));
                    return new Response(
                        JSON.stringify({
                            code: 'CF_ACCESS_DENIED',
                            message: cfErrMsg,
                            details: null,
                            hint: 'Configure valid Cloudflare Access Service Auth headers in Server Connection setup.'
                        }),
                        { status: 403, statusText: 'Forbidden', headers: { 'Content-Type': 'application/json' } }
                    );
                }
                if (isAuthBlocked && !isHtmlBlock) {
                    // A valid PostgREST response can use HTTP 401/403 for a
                    // SQL function's authorization denial. Preserve SQLSTATE
                    // responses for the caller; only gateway/JWT failures
                    // should mark the NAS credential itself as rejected.
                    let deniedBody: any = null;
                    try {
                        const deniedText = await resp.clone().text();
                        deniedBody = deniedText ? JSON.parse(deniedText) : null;
                    } catch {}
                    const deniedCode = String(deniedBody?.code || '').toUpperCase();
                    if (/^[0-9A-Z]{5}$/.test(deniedCode) && !['28000', '28P01'].includes(deniedCode)) {
                        return resp;
                    }
                    if (isOperatorCredentialRpc && resp.status === 403) {
                        // Distinguish genuine PostgREST erp_authenticate_operator 403 (INVALID_CREDENTIALS / AUTH_RATE_LIMITED)
                        // from a JSON 403 returned by Cloudflare Access or an upstream gateway.
                        let clonedBodyText = '';
                        try {
                            clonedBodyText = await resp.clone().text();
                        } catch {}
                        let parsedBody: any = null;
                        try {
                            parsedBody = clonedBodyText ? JSON.parse(clonedBodyText) : null;
                        } catch {}
                        const isGenuineOperatorDenial = Boolean(
                            parsedBody &&
                            typeof parsedBody === 'object' &&
                            ('authenticated' in parsedBody || 'error_code' in parsedBody)
                        );
                        if (!isGenuineOperatorDenial) {
                            const gatewayMsg = (parsedBody?.aud || parsedBody?.status_code === 403)
                                ? 'Cloudflare Access denied workstation access (403). Verify CF-Access-Client-Id and CF-Access-Client-Secret.'
                                : `Database authorization rejected: ${resp.status} ${resp.statusText} (PostgREST authentication error)`;
                            failoverEngine.recordNasAuthorizationFailure(new Error(gatewayMsg));
                            return new Response(
                                JSON.stringify({
                                    code: (parsedBody?.aud || parsedBody?.status_code === 403) ? 'CF_ACCESS_DENIED' : 'PGRST301',
                                    message: gatewayMsg,
                                    details: null,
                                    hint: 'Verify Cloudflare Access Service Auth headers and NAS JWT in Server Connection setup.'
                                }),
                                { status: resp.status, statusText: resp.statusText, headers: { 'Content-Type': 'application/json' } }
                            );
                        }
                        return resp;
                    }
                    if (!isOperatorCredentialRpc) {
                        failoverEngine.recordNasAuthorizationFailure(
                            new Error(`Database authorization rejected: ${resp.status} ${resp.statusText} (PostgREST authentication error)`)
                        );
                    }
                    return resp;
                }
                if (isOperatorCredentialRpc && isHtmlBlock && isAuthBlocked) {
                    const cfErrMsg = `Cloudflare Access or proxy blocked authentication (${resp.status} ${resp.statusText}). Verify CF-Access-Client-Id and CF-Access-Client-Secret.`;
                    failoverEngine.recordNasAuthorizationFailure(new Error(cfErrMsg));
                    return new Response(
                        JSON.stringify({
                            code: 'CF_ACCESS_DENIED',
                            message: cfErrMsg,
                            details: null,
                            hint: 'Configure valid Cloudflare Access Service Auth headers in Server Connection setup.'
                        }),
                        { status: 403, statusText: 'Forbidden', headers: { 'Content-Type': 'application/json' } }
                    );
                }

                let classifiedError: string;
                if (isHtmlBlock && isAuthBlocked) {
                    classifiedError = `Database proxy/access blocked: ${resp.status} ${resp.statusText} (HTML response from proxy/gateway)`;
                } else if (isServerError) {
                    classifiedError = `Database server error: ${resp.status} ${resp.statusText}`;
                } else if (isHtmlBlock) {
                    classifiedError = `Database returned unexpected HTML gateway response: ${resp.status} ${resp.statusText}`;
                } else {
                    classifiedError = `Database request rejected: ${resp.status} ${resp.statusText}`;
                }

                throw new Error(classifiedError);
            } catch (err: any) {
                clearTimeout(timeoutId);
                const isTimeout = controller.signal.aborted || err?.name === 'AbortError' || err?.message?.includes('aborted');
                const isConnRefused = err?.message?.includes('ECONNREFUSED');
                const errMsg = isTimeout
                    ? 'Database connection timeout (6000ms)'
                    : isConnRefused
                    ? 'Database connection refused'
                    : (err?.message || 'Database connection failed');

                const classifiedErr = new Error(errMsg);
                if (DatabaseFailoverEngine.isAuthorizationError(classifiedErr)) {
                    failoverEngine.recordNasAuthorizationFailure(classifiedErr);
                } else {
                    failoverEngine.recordNasFailure(classifiedErr);
                }

                // ARCHITECTURAL MANDATE:
                // Low-level transport MUST NOT blindly replay mutation requests (POST, PUT, PATCH, DELETE).
                // DatabaseFailoverEngine is the sole authority for write execution, idempotency, and journaling.
                // Replaying a write mutation after an ambiguous timeout risks duplicate record creation.
                if (!isRead) {
                    throw new Error(`[NAS:FETCH] Mutation operation (${method}) failed or timed out on NAS: ${errMsg}. Low-level replay rejected to protect database integrity.`);
                }

                // Return an immediate HTTP 502/504 JSON response for failed reads instead of throwing
                // raw transport errors into @supabase/postgrest-js's 1s+2s+4s retry loop (7s UI stall).
                // HTTP 502/504 are outside postgrest-js's retryable statuses (503/520) while returning { error }.
                return new Response(
                    JSON.stringify({
                        code: isTimeout ? 'NAS_TIMEOUT' : isConnRefused ? 'ECONNREFUSED' : 'NAS_UNAVAILABLE',
                        message: errMsg,
                        details: err?.message || null,
                        hint: 'nasFetch:recorded',
                    }),
                    {
                        status: isTimeout ? 504 : 502,
                        statusText: isTimeout ? 'Gateway Timeout' : 'Bad Gateway',
                        headers: { 'Content-Type': 'application/json' },
                    }
                );
            } finally {
                clearTimeout(timeoutId);
                if (init?.signal) {
                    init.signal.removeEventListener('abort', onUpstreamAbort);
                }
            }
        };

        const nasKey = config.nasAnonKey || config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY);
        nasClient = createClient(url, nasKey, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false
            },
            accessToken: async () => {
                const diag = config.nasJwtToken ? validateNasJwtClaims(config.nasJwtToken) : getNasJwtDiagnostics();
                return config.nasJwtToken && diag.status === 'valid' ? config.nasJwtToken : '';
            },
            global: {
                fetch: nasFetch,
                headers: {
                    'x-app-name': 'LE-SOFT-NAS',
                    ...cfHeaders,
                }
            }
        });

        // Register updated client with failover engine (TrueNAS primary only; Supabase Cloud decommissioned)
        failoverEngine.registerClients({
            nas: nasClient,
            supabase: null,
            supabaseAdmin: null,
            makeGateway: null
        });

        setImmediate(async () => {
            try {
                const { DurableOutboxService } = await import('./services/outbox/DurableOutboxService');
                const { DurableUploadService } = await import('./services/media/DurableUploadService');
                const { ConsolidatedHealthEngine } = await import('./services/health/ConsolidatedHealthEngine');
                DurableOutboxService.getInstance().registerClients({ nas: nasClient, supabase: null });
                DurableUploadService.getInstance().registerClients({ nas: nasClient, supabase: null });
                ConsolidatedHealthEngine.getInstance().registerClients({ nas: nasClient, supabase: null });
            } catch {}
        });
    } catch (e: any) {
        console.error('[SUPABASE] Failed to recreate nasClient:', e.message);
    }
}

export function reinitSupabaseClients(): void {
    try {
        const config = loadConfig();

        // Stop any existing monitoring timer
        failoverEngine.stopBackgroundMonitoring();

        // Supabase Cloud runtime clients are decommissioned.
        supabaseClient = null;
        authClient = null;
        supabaseAdmin = null;
        makeCloudGateway = null;

        // Candidate NAS endpoint priority
        // Prioritize last working URL (if not an unauthenticated tunnel), then direct Tailscale IP (port 3001), then LAN
        const hasCf = Boolean(config.cfAccessClientId && config.cfAccessClientSecret);
        const lastWorking = failoverEngine.getLastWorkingNasUrl();
        const isLastWorkingValid = lastWorking && (!lastWorking.startsWith('https://') || hasCf);

        let defaultNasCandidate: string;
        if (NON_PRODUCTION) {
            defaultNasCandidate = config.nasUrl || config.nasLocalUrl || localNasUrl;
        } else if (isLastWorkingValid) {
            defaultNasCandidate = lastWorking;
        } else if (hasCf && config.nasTunnelUrl && isApprovedCloudflareDbTunnelUrl(config.nasTunnelUrl)) {
            defaultNasCandidate = config.nasTunnelUrl;
        } else if (config.nasUrl) {
            defaultNasCandidate = config.nasUrl;
        } else if (config.nasLocalUrl && config.nasLocalUrl !== 'http://192.168.1.14:3001') {
            defaultNasCandidate = config.nasLocalUrl;
        } else {
            defaultNasCandidate = 'http://100.88.85.6:3001';
        }
        recreateNasClient(defaultNasCandidate);

        failoverEngine.registerClients({
            nas: nasClient,
            supabase: null,
            supabaseAdmin: null,
            makeGateway: null,
            onRecreateNasClient: recreateNasClient
        });

        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            TelemetryEngine.getInstance().registerClients({
                supabase: nasClient,
                supabaseAdmin: nasClient
            });
        } catch {}

        const getCandidates = () => {
            const hasCfAccess = Boolean(config.cfAccessClientId && config.cfAccessClientSecret);
            const rawTunnel = config.nasTunnelUrl || 'https://db.lenas.me';
            const approvedTunnelUrl = !NON_PRODUCTION && hasCfAccess && isApprovedCloudflareDbTunnelUrl(rawTunnel)
                ? rawTunnel
                : undefined;
            return {
                localUrl: config.nasLocalUrl || (NON_PRODUCTION ? localNasUrl : 'http://192.168.1.14:3001'),
                publicUrl: config.nasUrl || (NON_PRODUCTION ? localNasUrl : 'http://100.88.85.6:3001'),
                tunnelUrl: approvedTunnelUrl,
                cfHeaders: approvedTunnelUrl ? getApprovedCfAccessHeaders(approvedTunnelUrl, 'db') : {}
            };
        };

        // Bounded startup check (resolves in ~300ms against Tailscale)
        const activeCandidates = getCandidates();
        const configuredUrls = new Set([activeCandidates.localUrl, activeCandidates.publicUrl, activeCandidates.tunnelUrl].filter(Boolean));
        dbReadyPromise = failoverEngine.checkNasConnectivity(activeCandidates).then(online => {
            const status = failoverEngine.getStatus();
            isNasOnline = status.isNasReachable;
            connectionState = status.connectionTier;
            activeNasUrl = status.activeNasUrl;
            if (activeNasUrl && configuredUrls.has(activeNasUrl) && activeNasUrl !== defaultNasCandidate) {
                recreateNasClient(activeNasUrl);
            }
            return online;
        }).catch(() => false);

        // Start background health monitor (10s cycle) and retention audit
        failoverEngine.startBackgroundMonitoring(getCandidates);

        // Register and wire resilience engines asynchronously to break circular dependencies
        setImmediate(async () => {
            try {
                const { DurableOutboxService } = await import('./services/outbox/DurableOutboxService');
                const { DurableUploadService } = await import('./services/media/DurableUploadService');
                const { ConsolidatedHealthEngine } = await import('./services/health/ConsolidatedHealthEngine');

                DurableOutboxService.getInstance().registerClients({ nas: nasClient, supabase: null });
                DurableUploadService.getInstance().registerClients({ nas: nasClient, supabase: null });
                ConsolidatedHealthEngine.getInstance().registerClients({ nas: nasClient, supabase: null });

                // Start background workers (only in non-test runtime)
                if (process.env.NODE_ENV !== 'test') {
                    DurableOutboxService.getInstance().startWorker(1000);
                    DurableUploadService.getInstance().startWorker(3000);
                    ConsolidatedHealthEngine.getInstance().startMonitoring(10000);
                }
            } catch (err: any) {
                console.warn('[NAS] Resilience engine deferred registration warning:', err.message);
            }
        });

        console.log('[NAS] TrueNAS PostgREST client initialized via FailoverEngine.');
    } catch (e: any) {
        console.error('[SUPABASE] Failed to initialize clients:', e.message);
    }
}

/**
 * Waits briefly for startup endpoint resolution (and triggers one fresh probe if
 * NAS is currently marked offline) so authentication hits the fastest reachable
 * TrueNAS endpoint instead of racing against an unreachable startup default.
 */
export async function ensureNasReadyForAuth(timeoutMs = 2500): Promise<SupabaseClient | null> {
    try {
        if (dbReadyPromise) {
            await Promise.race([
                dbReadyPromise.catch(() => false),
                new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs))
            ]);
        }

        const status = failoverEngine.getStatus();
        if (!status.isNasReachable) {
            const config = loadConfig();
            const hasCfAccess = Boolean(config.cfAccessClientId && config.cfAccessClientSecret);
            const rawTunnel = config.nasTunnelUrl || (NON_PRODUCTION ? '' : 'https://db.lenas.me');
            const approvedTunnelUrl = !NON_PRODUCTION && hasCfAccess && isApprovedCloudflareDbTunnelUrl(rawTunnel)
                ? rawTunnel
                : undefined;
            const candidates = {
                localUrl: config.nasLocalUrl || (NON_PRODUCTION ? localNasUrl : 'http://192.168.1.14:3001'),
                publicUrl: config.nasUrl || (NON_PRODUCTION ? localNasUrl : 'http://100.88.85.6:3001'),
                tunnelUrl: approvedTunnelUrl,
                cfHeaders: approvedTunnelUrl ? getApprovedCfAccessHeaders(approvedTunnelUrl, 'db') : {}
            };
            await Promise.race([
                failoverEngine.checkNasConnectivity(candidates).catch(() => false),
                new Promise<boolean>(resolve => setTimeout(() => resolve(false), timeoutMs))
            ]);
            const refreshed = failoverEngine.getStatus();
            isNasOnline = refreshed.isNasReachable;
            connectionState = refreshed.connectionTier;
            activeNasUrl = refreshed.activeNasUrl;
            const configuredUrls = new Set([candidates.localUrl, candidates.publicUrl, candidates.tunnelUrl].filter(Boolean));
            if (refreshed.activeNasUrl && configuredUrls.has(refreshed.activeNasUrl)) {
                recreateNasClient(refreshed.activeNasUrl);
            }
        }
    } catch {}
    return nasClient;
}

// Electron's OS-backed safeStorage may not be usable until the app is ready.
// Defer the first config read/client initialization in packaged runtime so
// encrypted NAS JWTs are not incorrectly treated as undecryptable at startup.
if (typeof app?.whenReady === 'function' && app?.isReady?.() === false) {
    app.whenReady()
        .then(() => reinitSupabaseClients())
        .catch((err: any) => console.error('[SUPABASE] Deferred client initialization failed:', err?.message || err));
} else {
    // Preserve immediate initialization in tests and consumers that import this
    // module after Electron readiness (including local non-Electron tooling).
    reinitSupabaseClients();
}

/**
 * Returns prioritized storage candidate base URLs for TrueNAS storage.
 * Prioritizes direct Tailscale (port 8081) and LAN (port 8081) over Cloudflare Tunnel (storage.lenas.me).
 */
export function getNasStorageCandidates(): string[] {
    const config = loadConfig();
    const nonProduction = isNonProductionEnvironment();
    const candidates = [
        config.nasStorageUrl || (nonProduction ? 'http://127.0.0.1:8081' : 'http://100.88.85.6:8081'),
        config.nasLocalStorageUrl || (nonProduction ? 'http://127.0.0.1:8081' : 'http://192.168.1.14:8081'),
        config.nasTunnelStorageUrl || (nonProduction ? '' : 'https://storage.lenas.me'),
        process.env.NAS_STORAGE_URL,
        process.env.NAS_LOCAL_STORAGE_URL,
        process.env.NAS_TUNNEL_STORAGE_URL
    ].filter(Boolean);
    return Array.from(new Set(candidates.filter((candidate): candidate is string =>
        typeof candidate === 'string' && (!nonProduction || isAllowedNonProductionEndpoint(candidate))
    )));
}

export default supabase;

