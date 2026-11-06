import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { app } from 'electron';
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
} from './secure-storage';
import { isLicensed } from './license-manager';
import { assertNonProductionEndpoints, getRuntimeEnvironment, isAllowedNonProductionEndpoint, isNonProductionEnvironment } from './runtime-environment';


// ─────────────────────────────────────────────────────────────────────────────
// Config path — stored in the OS user-data directory (never in Git)
// macOS:   ~/Library/Application Support/le-soft/supabase-config.json
// Windows: %APPDATA%\le-soft\supabase-config.json
// ─────────────────────────────────────────────────────────────────────────────
function getConfigPath(): string {
    const defaultPath = path.join(app?.getPath ? app.getPath('userData') : path.join(process.env.APPDATA || process.cwd(), 'le-soft'), 'supabase-config.json');
    // Dev, test and staging must never inherit the installed production config.
    if (isNonProductionEnvironment()) return defaultPath;
    if (fs.existsSync(defaultPath)) return defaultPath;

    const candidates = [
        path.join(process.env.APPDATA || '', 'le-soft', 'supabase-config.json'),
        path.join(process.env.APPDATA || '', 'LE-SOFT', 'supabase-config.json'),
        path.join(process.env.APPDATA || '', 'supabase-config.json')
    ];
    for (const c of candidates) {
        if (c && fs.existsSync(c)) {
            return c;
        }
    }
    return defaultPath;
}

// Secret must be provided at runtime via environment variable or secure config — never hardcoded
const CREDENTIAL_SALT   = 'LE-SOFT-CREDENTIAL-ENCRYPT-SALT-v1-2026';
let nasJwtDecryptWarningLogged = false;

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
    serviceRoleKey?: string;
    nasUrl?: string;             // legacy Tailscale IP — kept for back-compat
    nasAnonKey?: string;
    nasJwtToken?: string;        // short-lived NAS-authenticated JWT; never shipped in release artifacts
    nasStorageUrl?: string;      // legacy
    nasLocalUrl?: string;        // LAN: http://192.168.1.14:3001
    nasLocalStorageUrl?: string; // LAN: http://192.168.1.14:8081
    nasTunnelUrl?: string;       // Cloudflare Tunnel: https://db.lenas.me
    nasTunnelStorageUrl?: string;// Cloudflare Tunnel: https://storage.lenas.me
    cfAccessClientId?: string;   // Cloudflare Access Service Token — Client ID
    cfAccessClientSecret?: string; // Cloudflare Access Service Token — Client Secret
}

// SECURITY: No credentials are hardcoded here.
// All keys must come from the on-disk config file written during first-time setup or environment variables.
// If the config file is absent, the app redirects to /setup via hasSupabaseConfig().
const NON_PRODUCTION = isNonProductionEnvironment();
const localSupabaseUrl = 'http://127.0.0.1:54321';
const localNasUrl = 'http://127.0.0.1:3001';
// Development uses only the ephemeral key generated by its isolated local
// Supabase stack. Production continues to load its service key from the
// encrypted app config or the explicitly configured production environment.
const runtimeServiceRoleKey = getRuntimeEnvironment() === 'development'
    ? process.env.LE_LOCAL_SUPABASE_SERVICE_ROLE_KEY || ''
    : process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const configuredSupabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const configuredSupabaseKey = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';
const endpointFromEnvironment = (value: string | undefined, fallback: string): string => {
    if (!value) return fallback;
    return !NON_PRODUCTION || isAllowedNonProductionEndpoint(value) ? value : fallback;
};
const safeConfiguredSupabaseUrl = configuredSupabaseUrl && isAllowedNonProductionEndpoint(configuredSupabaseUrl)
    ? configuredSupabaseUrl
    : '';
const safeConfiguredNasUrl = process.env.NAS_URL && isAllowedNonProductionEndpoint(process.env.NAS_URL)
    ? process.env.NAS_URL
    : '';

const EMPTY_DEFAULTS: SupabaseConfig = {
    url: NON_PRODUCTION ? (safeConfiguredSupabaseUrl || localSupabaseUrl) : (configuredSupabaseUrl || PUBLIC_SUPABASE_URL || ''),
    anonKey: NON_PRODUCTION ? configuredSupabaseKey : (configuredSupabaseKey || PUBLIC_SUPABASE_ANON_KEY || ''),
    serviceRoleKey: runtimeServiceRoleKey,
    nasUrl: NON_PRODUCTION ? (safeConfiguredNasUrl || localNasUrl) : (process.env.NAS_URL || 'http://100.88.85.6:3001'),
    nasAnonKey: process.env.NAS_ANON_KEY || (NON_PRODUCTION ? configuredSupabaseKey : PUBLIC_SUPABASE_ANON_KEY) || '',
    nasJwtToken: NON_PRODUCTION && getRuntimeEnvironment() !== 'staging' ? '' : (process.env.NAS_JWT_TOKEN || ''),
    nasStorageUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_STORAGE_URL, 'http://127.0.0.1:8081') : (process.env.NAS_STORAGE_URL || 'http://100.88.85.6:8081'),
    nasLocalUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_LOCAL_URL, localNasUrl) : (process.env.NAS_LOCAL_URL || 'http://192.168.1.14:3001'),
    nasLocalStorageUrl: NON_PRODUCTION ? endpointFromEnvironment(process.env.NAS_LOCAL_STORAGE_URL, 'http://127.0.0.1:8081') : (process.env.NAS_LOCAL_STORAGE_URL || 'http://192.168.1.14:8081'),
    nasTunnelUrl: NON_PRODUCTION ? (getRuntimeEnvironment() === 'staging' ? endpointFromEnvironment(process.env.NAS_TUNNEL_URL, '') : '') : (process.env.NAS_TUNNEL_URL || 'https://db.lenas.me'),
    nasTunnelStorageUrl: NON_PRODUCTION ? (getRuntimeEnvironment() === 'staging' ? endpointFromEnvironment(process.env.NAS_TUNNEL_STORAGE_URL, '') : '') : (process.env.NAS_TUNNEL_STORAGE_URL || 'https://storage.lenas.me'),
    cfAccessClientId: process.env.CF_ACCESS_CLIENT_ID || '',
    cfAccessClientSecret: process.env.CF_ACCESS_CLIENT_SECRET || ''
};
const clientPlaceholderKey = NON_PRODUCTION ? 'local-development-key' : 'placeholder';

export function loadConfig(): SupabaseConfig {
    const configPath = getConfigPath();
    try {
        if (!fs.existsSync(configPath)) {
            if (isNonProductionEnvironment()) return EMPTY_DEFAULTS;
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
            if (!fs.existsSync(configPath)) {
                try {
                    const key = deriveCredentialKey();
                    if (key) {
                        const url = decryptBlob(ENCRYPTED_URL, key);
                        const anonKey = decryptBlob(ENCRYPTED_ANON_KEY, key);
                        if (url.startsWith('https://') && anonKey.startsWith('eyJ')) {
                            const autoCfg: SupabaseConfig = { ...EMPTY_DEFAULTS, url, anonKey };
                            fs.mkdirSync(path.dirname(configPath), { recursive: true });
                            fs.writeFileSync(configPath, JSON.stringify(autoCfg, null, 2), { encoding: 'utf-8', mode: 0o600 });
                            console.log('[SUPABASE] Auto-configured credentials from embedded encrypted store.');
                            return autoCfg;
                        }
                    }
                } catch (err) {
                    console.warn('[SUPABASE] Could not auto-decrypt embedded credentials:', err);
                }
            }
        }
        if (fs.existsSync(configPath)) {
            const raw = fs.readFileSync(configPath, 'utf-8');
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

            // Decrypt or migrate serviceRoleKey (Privileged — fails closed if fallback or unencrypted without safeStorage)
            if (cfg.serviceRoleKey) {
                if (cfg.serviceRoleKey.startsWith('enc:v1:safeStorage:')) {
                    try {
                        cfg.serviceRoleKey = decryptPrivilegedSecret(cfg.serviceRoleKey);
                    } catch (err) {
                        console.error('[SUPABASE] Failed to decrypt serviceRoleKey:', err);
                        cfg.serviceRoleKey = '';
                    }
                } else if (cfg.serviceRoleKey.startsWith('enc:v1:fallback:')) {
                    console.error('[SUPABASE] Security policy violation: serviceRoleKey cannot use fallback storage. Refusing to load.');
                    cfg.serviceRoleKey = '';
                } else {
                    // Plaintext in existing file: migrate to safeStorage if available
                    if (isSafeStorageAvailable()) {
                        try {
                            const enc = encryptPrivilegedSecret(cfg.serviceRoleKey);
                            parsed.serviceRoleKey = enc;
                            needsMigration = true;
                        } catch {}
                    } else {
                        console.warn('[SUPABASE] safeStorage is unavailable; refusing to load plaintext serviceRoleKey');
                        cfg.serviceRoleKey = '';
                    }
                }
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
                        cfg.nasJwtToken = decryptPrivilegedSecret(cfg.nasJwtToken);
                    } catch (err) {
                        const recoveredToken = getDevelopmentNasJwtToken();
                        if (recoveredToken && isSafeStorageAvailable()) {
                            try {
                                cfg.nasJwtToken = recoveredToken;
                                parsed.nasJwtToken = encryptPrivilegedSecret(recoveredToken);
                                needsMigration = true;
                                if (!nasJwtDecryptWarningLogged) console.warn('[SUPABASE] Recovered and re-encrypted the NAS database credential for this development install.');
                            } catch {
                                cfg.nasJwtToken = recoveredToken;
                            }
                        } else {
                            cfg.nasJwtToken = '';
                            if (!nasJwtDecryptWarningLogged) console.error('[SUPABASE] NAS database credential cannot be decrypted; re-enter it in Database & API settings.');
                        }
                        nasJwtDecryptWarningLogged = true;
                    }
                } else if (cfg.nasJwtToken.startsWith('enc:v1:fallback:')) {
                    console.error('[SUPABASE] Refusing NAS JWT token stored without OS-backed encryption.');
                    cfg.nasJwtToken = '';
                } else if (isSafeStorageAvailable()) {
                    try {
                        parsed.nasJwtToken = encryptPrivilegedSecret(cfg.nasJwtToken);
                        needsMigration = true;
                    } catch {
                        cfg.nasJwtToken = '';
                    }
                } else {
                    console.warn('[SUPABASE] Refusing to load a plaintext NAS JWT token without OS-backed encryption.');
                    cfg.nasJwtToken = '';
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

            // If we migrated any plaintext secrets, write back to disk immediately
            if (needsMigration) {
                try {
                    fs.writeFileSync(configPath, JSON.stringify(parsed, null, 2), { encoding: 'utf-8', mode: 0o600 });
                    try { fs.chmodSync(configPath, 0o600); } catch {}
                    console.log('[SUPABASE] Migrated plaintext privileged credentials to encrypted safeStorage.');
                } catch (e) {
                    console.warn('[SUPABASE] Failed to write back migrated credentials:', e);
                }
            }

            // Fill from environment defaults if missing
            if (!cfg.serviceRoleKey && EMPTY_DEFAULTS.serviceRoleKey) cfg.serviceRoleKey = EMPTY_DEFAULTS.serviceRoleKey;
            if (!cfg.cfAccessClientId && EMPTY_DEFAULTS.cfAccessClientId) cfg.cfAccessClientId = EMPTY_DEFAULTS.cfAccessClientId;
            if (!cfg.cfAccessClientSecret && EMPTY_DEFAULTS.cfAccessClientSecret) cfg.cfAccessClientSecret = EMPTY_DEFAULTS.cfAccessClientSecret;
            if (!cfg.nasJwtToken && EMPTY_DEFAULTS.nasJwtToken) cfg.nasJwtToken = EMPTY_DEFAULTS.nasJwtToken;
            if (!cfg.nasTunnelUrl) cfg.nasTunnelUrl = EMPTY_DEFAULTS.nasTunnelUrl;
            if (!cfg.nasTunnelStorageUrl) cfg.nasTunnelStorageUrl = EMPTY_DEFAULTS.nasTunnelStorageUrl;
            if (cfg.nasLocalUrl === 'http://100.88.85.6:3001') cfg.nasLocalUrl = 'http://192.168.1.14:3001';
            return cfg;
        }
    } catch (e) {
        console.warn('[SUPABASE] Could not load config file:', e);
    }
    // No config found — caller should redirect to /setup
    return EMPTY_DEFAULTS;
}

/**
 * Returns true if a valid Supabase config exists on disk.
 * Used by main.ts to decide whether to show the Setup screen on first launch.
 */
export function hasSupabaseConfig(): boolean {
    try {
        const cfg = loadConfig();
        if (cfg.url && cfg.anonKey) return true;
        if (isNonProductionEnvironment()) return false;
        // If config file is missing but machine has a verified license, auto-bootstrap
        try {
            const lic = isLicensed();
            if (lic.valid) {
                return bootstrapPublicClientConfig();
            }
        } catch {}
        return false;
    } catch {
        return false;
    }
}

export function saveSupabaseConfig(config: Partial<SupabaseConfig>): void {
    // Merge with any existing config so partial saves don't wipe other keys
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

    // Prepare disk payload with encrypted privileged credentials
    const diskPayload: Record<string, any> = { ...merged };

    // Encrypt serviceRoleKey (Privileged — fails closed if safeStorage unavailable)
    if (merged.serviceRoleKey && merged.serviceRoleKey.trim()) {
        if (!merged.serviceRoleKey.startsWith('enc:v1:')) {
            diskPayload.serviceRoleKey = encryptPrivilegedSecret(merged.serviceRoleKey);
        }
    }

    // Encrypt cfAccessClientSecret (Privileged — fails closed if safeStorage unavailable)
    if (merged.cfAccessClientSecret && merged.cfAccessClientSecret.trim()) {
        if (!merged.cfAccessClientSecret.startsWith('enc:v1:')) {
            diskPayload.cfAccessClientSecret = encryptPrivilegedSecret(merged.cfAccessClientSecret);
        }
    }

    // Encrypt NAS bearer token using OS-backed secure storage; never persist it as plaintext.
    if (merged.nasJwtToken && merged.nasJwtToken.trim()) {
        if (!merged.nasJwtToken.startsWith('enc:v1:')) {
            diskPayload.nasJwtToken = encryptPrivilegedSecret(merged.nasJwtToken);
        }
    }

    // Encrypt cfAccessClientId (Standard)
    if (merged.cfAccessClientId && merged.cfAccessClientId.trim()) {
        if (!merged.cfAccessClientId.startsWith('enc:v1:')) {
            diskPayload.cfAccessClientId = encryptStandardSecret(merged.cfAccessClientId);
        }
    }

    const configPath = getConfigPath();
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(diskPayload, null, 2), { encoding: 'utf-8', mode: 0o600 });
    try { fs.chmodSync(configPath, 0o600); } catch {}
    console.log('[SUPABASE] Config saved securely to', configPath);
    
    // Automatically refresh in-memory clients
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
    try {
        const configPath = getConfigPath();
        const url = NON_PRODUCTION ? EMPTY_DEFAULTS.url : PUBLIC_SUPABASE_URL;
        const anonKey = NON_PRODUCTION ? EMPTY_DEFAULTS.anonKey : PUBLIC_SUPABASE_ANON_KEY;

        if (NON_PRODUCTION && (!url || !anonKey || !isAllowedNonProductionEndpoint(url))) {
            console.warn(`[CONFIG] ${getRuntimeEnvironment()} setup requires an explicitly configured local/staging Supabase URL and anon key.`);
            return false;
        }

        if (!url || !anonKey || (!NON_PRODUCTION && (!url.startsWith('https://') || !anonKey.startsWith('eyJ')))) {
            console.error('[CONFIG] Public Supabase client configuration is invalid or missing.');
            return false;
        }

        // If a valid config already exists on disk, do not overwrite it unnecessarily
        if (fs.existsSync(configPath)) {
            try {
                const existing = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
                if (existing.url && existing.anonKey) {
                    console.log('[CONFIG] Existing valid Supabase configuration preserved.');
                    reinitSupabaseClients();
                    return true;
                }
            } catch {
                // If existing file is invalid JSON, repair below
            }
        }

        // Initialize supabase-config.json with non-secret public client configuration
        const newConfig: SupabaseConfig = {
            ...EMPTY_DEFAULTS,
            url,
            anonKey,
        };

        fs.mkdirSync(path.dirname(configPath), { recursive: true });
        fs.writeFileSync(configPath, JSON.stringify(newConfig, null, 2), { encoding: 'utf-8', mode: 0o600 });
        try { fs.chmodSync(configPath, 0o600); } catch {}
        console.log('[CONFIG] Public Supabase client configuration bootstrapped to', configPath);

        reinitSupabaseClients();
        return true;
    } catch (e: any) {
        console.error('[CONFIG] Failed to bootstrap public client configuration:', e.message);
        return false;
    }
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
    // 1. Try public configuration bootstrap first (no secret required)
    if (PUBLIC_SUPABASE_URL && PUBLIC_SUPABASE_ANON_KEY) {
        return bootstrapPublicClientConfig();
    }

    // 2. Legacy fallback: derive key if LE_GENERATION_SECRET is present
    try {
        const key = deriveCredentialKey();
        if (!key) {
            console.warn('[CREDENTIALS] Decryption secret not configured in environment.');
            return false;
        }
        const url     = decryptBlob(ENCRYPTED_URL, key);
        const anonKey = decryptBlob(ENCRYPTED_ANON_KEY, key);

        // Sanity check: decrypted values must look like real credentials
        if (!url.startsWith('https://') || !anonKey.startsWith('eyJ')) {
            console.error('[CREDENTIALS] Decryption produced invalid output. Blob may be corrupted or key is invalid.');
            return false;
        }

        // Save to userData config — this is what supabase.ts reads on next launch
        saveSupabaseConfig({ url, anonKey });
        console.log('[CREDENTIALS] Supabase credentials auto-configured from embedded encrypted store.');
        return true;
    } catch (e: any) {
        console.error('[CREDENTIALS] Failed to decrypt embedded credentials:', e.message);
        return false;
    }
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
export let connectionState: 'supabase' | 'nas_local' | 'nas_tunnel' | 'nas_public' = 'supabase';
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
    if (!supabaseClient) {
        throw new Error('[AUTH] Supabase Auth client is not initialized.');
    }
    return supabaseClient;
}

// Proxy wrapper for the default export/standard client so external modules
// always reference the authoritative active client determined by failoverEngine.
export const supabase = new Proxy({} as SupabaseClient, {
    get(target, prop, receiver) {
        if (prop === 'auth') {
            if (supabaseClient) return supabaseClient.auth;
            throw new Error('[AUTH] Supabase Auth client is not initialized.');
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

export function getDbClients() {
    const status = failoverEngine.getStatus();
    isNasOnline = status.isNasReachable;
    connectionState = status.connectionTier;
    activeNasUrl = status.activeNasUrl;
    return {
        nas: nasClient,
        supabase: supabaseClient,
        active: failoverEngine.getActiveClient()
    };
}

export function getCfAccessHeaders(): Record<string, string> {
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

/** Returns the server-side NAS storage bearer header without exposing it to renderer code. */
export function getNasStorageAuthHeaders(): Record<string, string> {
    try {
        const token = loadConfig().nasJwtToken;
        return token ? { Authorization: `Bearer ${token}` } : {};
    } catch {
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
        const isTunnel = url.startsWith('https://');

        const cfHeaders: Record<string, string> = {};
        if (isTunnel && config.cfAccessClientId && config.cfAccessClientSecret) {
            cfHeaders['CF-Access-Client-Id']     = config.cfAccessClientId;
            cfHeaders['CF-Access-Client-Secret'] = config.cfAccessClientSecret;
        }

        const nasFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            let reqUrl = typeof input === 'string' ? input : input.toString();
            let relativePath = '';
            try {
                const parsed = new URL(reqUrl);
                relativePath = parsed.pathname + parsed.search;
            } catch {
                relativePath = reqUrl;
            }

            // ARCHITECTURAL HARD SEPARATION:
            // nasFetch is exclusively a DATABASE transport for NAS PostgREST.
            // Under no circumstances may Auth traffic (/auth/v1/*) be routed to NAS PostgREST or
            // recorded as a database failure in DatabaseFailoverEngine.
            // If an auth request ever reaches nasFetch, bypass NAS completely and forward directly
            // to the authoritative Supabase Cloud Auth service endpoint without modifying headers or recording NAS failure.
            if (relativePath.includes('/auth/v1/')) {
                const authTargetBase = config.url || EMPTY_DEFAULTS.url;
                const cleanAuthPath = relativePath.startsWith('/') ? relativePath : '/' + relativePath;
                const targetAuthUrl = new URL(cleanAuthPath, authTargetBase).toString();

                const authHeader = (init?.headers instanceof Headers)
                    ? init.headers.get('Authorization')
                    : (init?.headers as any)?.Authorization || (init?.headers as any)?.authorization;
                const jwtInfo = inspectJwtIssuerSafely(authHeader);

                console.warn(`[NAS:FETCH:AUTH_ISOLATION] Intercepted Auth service request to '${relativePath}'. Routing cleanly to Supabase Auth endpoint (${authTargetBase}). TokenPresent: ${jwtInfo.present}, Issuer: ${jwtInfo.issuer}`);
                return fetch(targetAuthUrl, init);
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

            // The public anon key identifies this PostgREST project; NAS JWT authorizes the database role.
            // Never use a Supabase service-role key as the NAS bearer token.
            const nasDbKey = config.nasAnonKey || config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY);
            headers.set('apikey', nasDbKey);
            headers.set('Authorization', `Bearer ${config.nasJwtToken || nasDbKey}`);

            // Bounded 6000ms timeout for NAS requests to accommodate Tailscale WAN latency
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 6000);

            if (init?.signal) {
                init.signal.addEventListener('abort', () => controller.abort());
            }

            const mergedInit: RequestInit = {
                ...init,
                headers,
                signal: controller.signal
            };

            const t0 = Date.now();
            try {
                const resp = await fetch(nasTargetUrl, mergedInit);
                clearTimeout(timeoutId);

                const contentType = resp.headers.get('content-type') || '';
                const isHtmlBlock = contentType.includes('text/html');
                const isAuthBlocked = resp.status === 401 || resp.status === 403;
                const isServerError = resp.status >= 500;

                if (!isHtmlBlock && !isAuthBlocked && !isServerError) {
                    failoverEngine.recordNasSuccess(Date.now() - t0);
                    return resp;
                }

                let classifiedError: string;
                if (isHtmlBlock && isAuthBlocked) {
                    classifiedError = `Database proxy/access blocked: ${resp.status} ${resp.statusText} (HTML response from proxy/gateway)`;
                } else if (isAuthBlocked) {
                    classifiedError = `Database authorization rejected: ${resp.status} ${resp.statusText} (PostgREST authentication error)`;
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
                
                failoverEngine.recordNasFailure(new Error(errMsg));

                // ARCHITECTURAL MANDATE:
                // Low-level transport MUST NOT blindly replay mutation requests (POST, PUT, PATCH, DELETE).
                // DatabaseFailoverEngine is the sole authority for write execution, idempotency, and journaling.
                // Replaying a write mutation after an ambiguous timeout risks duplicate record creation.
                if (!isRead) {
                    throw new Error(`[NAS:FETCH] Mutation operation (${method}) failed or timed out on NAS: ${errMsg}. Low-level replay rejected to protect database integrity.`);
                }

                // Do not forward reads here. The caller must use DatabaseFailoverEngine so
                // the response source is recorded correctly and health state stays truthful.
                throw err;
            }
        };

        const nasKey = config.nasAnonKey || config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY);
        nasClient = createClient(url, nasKey, {
            auth: {
                persistSession: false,
                autoRefreshToken: false,
                detectSessionInUrl: false
            },
            accessToken: async () => config.nasJwtToken || nasKey,
            global: {
                fetch: nasFetch,
                headers: {
                    'x-app-name': 'LE-SOFT-NAS',
                    ...cfHeaders,
                }
            }
        });

        // Register updated client with failover engine
        failoverEngine.registerClients({
            nas: nasClient,
            supabase: supabaseClient,
            supabaseAdmin: supabaseAdmin,
            makeGateway: (NON_PRODUCTION && supabaseAdmin ? supabaseAdmin : makeCloudGateway) as unknown as SupabaseClient | null
        });

        setImmediate(async () => {
            try {
                const { DurableOutboxService } = await import('./services/outbox/DurableOutboxService');
                const { DurableUploadService } = await import('./services/media/DurableUploadService');
                const { ConsolidatedHealthEngine } = await import('./services/health/ConsolidatedHealthEngine');
                DurableOutboxService.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });
                DurableUploadService.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });
                ConsolidatedHealthEngine.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });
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
        
        // Initialize Supabase Client
        supabaseClient = createClient(config.url || EMPTY_DEFAULTS.url || 'http://127.0.0.1:54321', config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY || 'placeholder'), {
            auth: {
                persistSession: false,
                autoRefreshToken: true,
            },
            global: {
                headers: {
                    'x-app-name': 'LE-SOFT',
                },
            },
        });
        authClient = supabaseClient;
        
        supabaseAdmin = config.serviceRoleKey ? createClient(config.url, config.serviceRoleKey, {
            auth: {
                autoRefreshToken: false,
                persistSession: false
            }
        }) : null;

        makeCloudGateway = new MakeCloudGatewayClient(
            config.url || EMPTY_DEFAULTS.url || 'http://127.0.0.1:54321',
            config.anonKey || (NON_PRODUCTION ? clientPlaceholderKey : PUBLIC_SUPABASE_ANON_KEY || 'placeholder'),
            async () => {
                try {
                    const client = supabaseClient;
                    if (!client) return null;
                    const { data } = await client.auth.getSession();
                    return data.session?.access_token || null;
                } catch {
                    return null;
                }
            }
        );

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
        } else if (config.nasUrl) {
            defaultNasCandidate = config.nasUrl;
        } else if (config.nasLocalUrl && config.nasLocalUrl !== 'http://192.168.1.14:3001') {
            defaultNasCandidate = config.nasLocalUrl;
        } else if (hasCf && config.nasTunnelUrl) {
            defaultNasCandidate = config.nasTunnelUrl;
        } else {
            defaultNasCandidate = 'http://100.88.85.6:3001';
        }
        recreateNasClient(defaultNasCandidate);

        failoverEngine.registerClients({
            nas: nasClient,
            supabase: supabaseClient,
            supabaseAdmin: supabaseAdmin,
            makeGateway: (NON_PRODUCTION && supabaseAdmin ? supabaseAdmin : makeCloudGateway) as unknown as SupabaseClient | null,
            onRecreateNasClient: recreateNasClient
        });

        try {
            const { TelemetryEngine } = require('./services/telemetry/TelemetryEngine');
            TelemetryEngine.getInstance().registerClients({
                supabase: supabaseClient,
                supabaseAdmin: supabaseAdmin
            });
        } catch {}

        const getCandidates = () => {
            const hasCfAccess = Boolean(config.cfAccessClientId && config.cfAccessClientSecret);
            return {
                localUrl: config.nasLocalUrl || (NON_PRODUCTION ? localNasUrl : 'http://192.168.1.14:3001'),
                publicUrl: config.nasUrl || (NON_PRODUCTION ? localNasUrl : 'http://100.88.85.6:3001'),
                tunnelUrl: !NON_PRODUCTION && hasCfAccess ? (config.nasTunnelUrl || 'https://db.lenas.me') : undefined,
                cfHeaders: getCfAccessHeaders()
            };
        };

        // Bounded startup check (resolves in ~300ms against Tailscale)
        dbReadyPromise = failoverEngine.checkNasConnectivity(getCandidates()).then(online => {
            const status = failoverEngine.getStatus();
            isNasOnline = status.isNasReachable;
            connectionState = status.connectionTier;
            activeNasUrl = status.activeNasUrl;
            if (activeNasUrl && activeNasUrl !== defaultNasCandidate) {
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
                const { SupabaseQuotaManager } = await import('./services/quota/SupabaseQuotaManager');
                const { ConsolidatedHealthEngine } = await import('./services/health/ConsolidatedHealthEngine');

                DurableOutboxService.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });
                DurableUploadService.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });
                SupabaseQuotaManager.getInstance().registerClients({ supabase: supabaseAdmin || supabaseClient, reconciliation: supabaseAdmin });
                ConsolidatedHealthEngine.getInstance().registerClients({ nas: nasClient, supabase: supabaseClient });

                // Start background workers (only in non-test runtime)
                if (process.env.NODE_ENV !== 'test') {
                    DurableOutboxService.getInstance().startWorker(1000);
                    DurableUploadService.getInstance().startWorker(3000);
                    ConsolidatedHealthEngine.getInstance().startMonitoring(10000);
                    SupabaseQuotaManager.getInstance().startBackgroundAudit(60000);
                }
            } catch (err: any) {
                console.warn('[SUPABASE] Resilience engine deferred registration warning:', err.message);
            }
        });

        if (config.url && config.anonKey) {
            console.log('[SUPABASE] Clients successfully re-initialized with FailoverEngine →', config.url);
        } else {
            console.warn('[SUPABASE] Clients re-initialized with placeholders (redirecting to setup).');
        }
    } catch (e: any) {
        console.error('[SUPABASE] Failed to initialize clients:', e.message);
    }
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

