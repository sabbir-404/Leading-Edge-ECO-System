/**
 * WorkstationEnrollmentService.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Zero-manual-JWT automatic TrueNAS workstation enrollment & silent refresh.
 *
 * Security Invariants:
 *  - ZERO hardcoded or shared `nas_authenticated` JWTs.
 *  - ZERO bundled Cloudflare Service Auth secrets.
 *  - Generates a unique Ed25519 device keypair per workstation; private key and
 *    rotating refresh token are encrypted exclusively via Electron safeStorage
 *    (macOS Keychain / Windows DPAPI) in mode 0o600 files.
 *  - Preserves existing valid workstation credentials on upgrade (never overwrites
 *    an already-valid `nasJwtToken` or existing manual configuration).
 *  - Transparently enrolls fresh workstations on first staff sign-in via the
 *    TrueNAS enrollment service (`POST /api/workstation/login-enroll`), verifying
 *    the machine's Ed25519 V2 license + staff credentials via `erp_authenticate_operator`.
 *  - Silently rotates short-lived device JWTs (`POST /api/workstation/refresh`)
 *    before expiry using Ed25519 proof-of-possession signatures, and clears local
 *    state fail-closed if the server revokes the workstation.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import {
    encryptPrivilegedSecret,
    decryptPrivilegedSecret,
    isSafeStorageAvailable,
    getUserDataPath,
} from '../../secure-storage';
import { isLicensed } from '../../license-manager';
import { getRuntimeEnvironment, isNonProductionEnvironment } from '../../runtime-environment';
import {
    loadConfig,
    saveSupabaseConfig,
    validateNasJwtClaims,
    getNasJwtDiagnostics,
    migrateLegacyConfigToCanonical,
    ensureNasReadyForAuth,
} from '../../supabase';
import { resolveEnrollmentServiceCandidates } from '../../config/production-endpoints';

const ENROLLMENT_FILE_NAME = 'workstation-enrollment.json';
const INSTALLATION_ID_FILE_NAME = 'installation_id.json';
const JWT_REFRESH_LEAD_TIME_MS = 2 * 60 * 60 * 1000; // Refresh silently when < 2h remain
const ENROLLMENT_HTTP_TIMEOUT_MS = 6000;
const STATUS_PROBE_TIMEOUT_MS = 1800;

interface StoredWorkstationEnrollmentRecord {
    version: 1;
    installationId: string;
    machineId: string;
    devicePublicKeyPem: string;
    devicePrivateKeyEnc: string; // enc:v1:safeStorage:...
    refreshTokenEnc?: string;    // enc:v1:safeStorage:...
    refreshExpiresAt?: string | null;
    enrollmentId?: number | null;
    enrolledAt?: string | null;
    lastRefreshedAt?: string | null;
    enrollmentServiceUrl?: string | null;
}

export interface EnrollmentCapabilityStatus {
    enrollmentServiceReachable: boolean;
    enrollmentEnabled: boolean;
    enrollmentEndpoint: string | null;
    hasStoredEnrollment: boolean;
    jwtNeedsRefresh: boolean;
}

export interface WorkstationLoginEnrollResult {
    attempted: boolean;
    authenticated: boolean;
    errorCode?: string;
    error?: string;
    sessionToken?: string;
    expiresAt?: string;
    user?: any;
    enrollmentId?: number;
}

export interface WorkstationRefreshResult {
    refreshed: boolean;
    revoked?: boolean;
    errorCode?: string;
    error?: string;
}

let inFlightRefresh: Promise<WorkstationRefreshResult> | null = null;
let lastKnownEnrollmentEndpoint: string | null = null;

function getEnrollmentFilePath(): string {
    return path.join(getUserDataPath(), ENROLLMENT_FILE_NAME);
}

function getOrCreateInstallationId(): string {
    const idPath = path.join(getUserDataPath(), INSTALLATION_ID_FILE_NAME);
    try {
        if (fs.existsSync(idPath)) {
            const parsed = JSON.parse(fs.readFileSync(idPath, 'utf8'));
            if (typeof parsed?.installationId === 'string' && parsed.installationId.trim().length >= 5) {
                return parsed.installationId.trim();
            }
        }
    } catch {}

    const freshId = `inst-${crypto.randomUUID()}`;
    try {
        fs.mkdirSync(path.dirname(idPath), { recursive: true, mode: 0o700 });
        fs.writeFileSync(idPath, JSON.stringify({ installationId: freshId, createdAt: Date.now() }, null, 2), { encoding: 'utf8', mode: 0o600 });
        try { fs.chmodSync(idPath, 0o600); } catch {}
    } catch {}
    return freshId;
}

function readStoredEnrollment(): StoredWorkstationEnrollmentRecord | null {
    const filePath = getEnrollmentFilePath();
    if (!fs.existsSync(filePath)) return null;
    try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (
            parsed &&
            parsed.version === 1 &&
            typeof parsed.installationId === 'string' &&
            typeof parsed.devicePublicKeyPem === 'string' &&
            typeof parsed.devicePrivateKeyEnc === 'string'
        ) {
            return parsed as StoredWorkstationEnrollmentRecord;
        }
    } catch {}
    return null;
}

function writeStoredEnrollment(record: StoredWorkstationEnrollmentRecord): void {
    const filePath = getEnrollmentFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(filePath, 0o600); } catch {}
}

export function clearWorkstationEnrollment(): void {
    try {
        const filePath = getEnrollmentFilePath();
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {}
}

/**
 * Ensures this workstation has a stable, machine-bound Ed25519 device keypair
 * whose private key is sealed inside OS safeStorage (macOS Keychain / Windows DPAPI).
 */
export function ensureWorkstationDeviceIdentity(): {
    installationId: string;
    machineId: string;
    devicePublicKeyPem: string;
    devicePrivateKeyPem: string;
    record: StoredWorkstationEnrollmentRecord;
} {
    if (!isSafeStorageAvailable()) {
        throw new Error('OS secure storage (safeStorage) is unavailable; refusing to store workstation enrollment keys unencrypted.');
    }

    const lic = isLicensed();
    const machineId = lic.machineId;
    const installationId = getOrCreateInstallationId();
    const existing = readStoredEnrollment();

    if (existing && existing.installationId === installationId && existing.machineId === machineId) {
        try {
            const decryptedPriv = decryptPrivilegedSecret(existing.devicePrivateKeyEnc);
            if (decryptedPriv.includes('BEGIN PRIVATE KEY')) {
                return {
                    installationId,
                    machineId,
                    devicePublicKeyPem: existing.devicePublicKeyPem,
                    devicePrivateKeyPem: decryptedPriv,
                    record: existing,
                };
            }
        } catch {
            // Re-generate fresh device identity if OS keychain / machine context changed
        }
    }

    const pair = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const encryptedPrivateKey = encryptPrivilegedSecret(pair.privateKey);
    if (decryptPrivilegedSecret(encryptedPrivateKey) !== pair.privateKey) {
        throw new Error('OS safeStorage round-trip check failed for workstation device key.');
    }

    const record: StoredWorkstationEnrollmentRecord = {
        version: 1,
        installationId,
        machineId,
        devicePublicKeyPem: pair.publicKey.trim(),
        devicePrivateKeyEnc: encryptedPrivateKey,
        enrollmentServiceUrl: existing?.enrollmentServiceUrl || null,
    };
    writeStoredEnrollment(record);

    return {
        installationId,
        machineId,
        devicePublicKeyPem: record.devicePublicKeyPem,
        devicePrivateKeyPem: pair.privateKey,
        record,
    };
}

function getPrioritizedEnrollmentEndpoints(): string[] {
    const cfg = loadConfig();
    const candidates = resolveEnrollmentServiceCandidates({
        nasEnrollmentUrl: (cfg as any).nasEnrollmentUrl,
        nasUrl: cfg.nasUrl,
        nasLocalUrl: cfg.nasLocalUrl,
    });
    const stored = readStoredEnrollment();
    const preferred = [lastKnownEnrollmentEndpoint, stored?.enrollmentServiceUrl].filter(
        (u): u is string => Boolean(u && candidates.includes(u))
    );
    return Array.from(new Set([...preferred, ...candidates]));
}

async function fetchJsonWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<{ ok: boolean; status: number; data: any }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        let data: any = null;
        try {
            data = await res.json();
        } catch {}
        return { ok: res.ok, status: res.status, data };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Checks whether any reachable TrueNAS enrollment endpoint advertises automatic
 * workstation enrollment support (`GET /api/workstation/status`).
 */
export async function probeWorkstationEnrollmentStatus(): Promise<EnrollmentCapabilityStatus> {
    const stored = readStoredEnrollment();
    const hasStoredEnrollment = Boolean(stored?.refreshTokenEnc);
    const jwtDiag = getNasJwtDiagnostics();
    let jwtNeedsRefresh = jwtDiag.status !== 'valid';
    if (jwtDiag.status === 'valid' && jwtDiag.expiresAtIso) {
        const expMs = Date.parse(jwtDiag.expiresAtIso);
        if (Number.isFinite(expMs) && expMs - Date.now() <= JWT_REFRESH_LEAD_TIME_MS) {
            jwtNeedsRefresh = true;
        }
    }

    const endpoints = getPrioritizedEnrollmentEndpoints();
    if (endpoints.length === 0) {
        return {
            enrollmentServiceReachable: false,
            enrollmentEnabled: false,
            enrollmentEndpoint: null,
            hasStoredEnrollment,
            jwtNeedsRefresh,
        };
    }

    const probes = endpoints.map(async (baseUrl) => {
        const res = await fetchJsonWithTimeout(
            `${baseUrl}/api/workstation/status`,
            { method: 'GET', headers: { Accept: 'application/json' } },
            STATUS_PROBE_TIMEOUT_MS
        );
        if (res.ok && res.data && typeof res.data.enrollmentEnabled === 'boolean') {
            return { baseUrl, enrollmentEnabled: res.data.enrollmentEnabled };
        }
        throw new Error(`HTTP ${res.status}`);
    });

    try {
        const winner = await Promise.any(probes);
        if (winner.enrollmentEnabled) {
            lastKnownEnrollmentEndpoint = winner.baseUrl;
        }
        return {
            enrollmentServiceReachable: true,
            enrollmentEnabled: winner.enrollmentEnabled,
            enrollmentEndpoint: winner.baseUrl,
            hasStoredEnrollment,
            jwtNeedsRefresh,
        };
    } catch {
        return {
            enrollmentServiceReachable: false,
            enrollmentEnabled: false,
            enrollmentEndpoint: null,
            hasStoredEnrollment,
            jwtNeedsRefresh,
        };
    }
}

/**
 * Automatically migrates unambiguous legacy configurations on upgrade (preserving
 * existing valid credentials byte-for-byte without overwriting) and silently
 * refreshes an enrolled workstation's device JWT if it is expired or near expiry.
 */
export async function initializeWorkstationProvisioning(): Promise<{
    migratedLegacyConfig: boolean;
    refreshedJwt: boolean;
    revoked: boolean;
    jwtStatus: string;
}> {
    let migratedLegacyConfig = false;
    try {
        if (!isNonProductionEnvironment()) {
            const mig = migrateLegacyConfigToCanonical();
            migratedLegacyConfig = mig.migrated;
        }
    } catch {}

    const cfg = loadConfig();
    const diag = cfg.nasJwtToken ? validateNasJwtClaims(cfg.nasJwtToken) : getNasJwtDiagnostics();

    // Never overwrite an already-valid workstation JWT with plenty of lifetime remaining
    if (diag.status === 'valid' && diag.expiresAtIso) {
        const remainingMs = Date.parse(diag.expiresAtIso) - Date.now();
        if (Number.isFinite(remainingMs) && remainingMs > JWT_REFRESH_LEAD_TIME_MS) {
            return {
                migratedLegacyConfig,
                refreshedJwt: false,
                revoked: false,
                jwtStatus: diag.status,
            };
        }
    }

    // If workstation is already enrolled with a stored refresh token, silently rotate before expiry
    const stored = readStoredEnrollment();
    if (stored?.refreshTokenEnc) {
        const refreshRes = await trySilentRefreshWorkstationJwt();
        const postDiag = getNasJwtDiagnostics();
        return {
            migratedLegacyConfig,
            refreshedJwt: refreshRes.refreshed,
            revoked: Boolean(refreshRes.revoked),
            jwtStatus: postDiag.status,
        };
    }

    return {
        migratedLegacyConfig,
        refreshedJwt: false,
        revoked: false,
        jwtStatus: diag.status,
    };
}

/**
 * Performs proof-of-possession Ed25519 silent refresh of the workstation's
 * short-lived `nas_authenticated` JWT without prompting the user.
 */
export async function trySilentRefreshWorkstationJwt(): Promise<WorkstationRefreshResult> {
    if (inFlightRefresh) return inFlightRefresh;

    inFlightRefresh = (async (): Promise<WorkstationRefreshResult> => {
        try {
            if (!isSafeStorageAvailable()) {
                return { refreshed: false, errorCode: 'SAFESTORAGE_UNAVAILABLE', error: 'OS secure storage unavailable.' };
            }
            const stored = readStoredEnrollment();
            if (!stored?.refreshTokenEnc) {
                return { refreshed: false, errorCode: 'NOT_ENROLLED' };
            }

            const lic = isLicensed();
            if (!lic.valid || !lic.key) {
                return { refreshed: false, errorCode: 'LICENSE_REQUIRED', error: 'Valid workstation license is required.' };
            }

            const refreshToken = decryptPrivilegedSecret(stored.refreshTokenEnc);
            const devicePrivateKeyPem = decryptPrivilegedSecret(stored.devicePrivateKeyEnc);
            const endpoints = getPrioritizedEnrollmentEndpoints();
            if (endpoints.length === 0) {
                return { refreshed: false, errorCode: 'NO_ENROLLMENT_ENDPOINT' };
            }

            for (const baseUrl of endpoints) {
                // Generate fresh signed proof per endpoint so multi-endpoint retries never replay a consumed nonce.
                const timestamp = Date.now();
                const nonce = crypto.randomBytes(16).toString('hex');
                const payloadToSign = Buffer.from(`${stored.installationId}|${lic.machineId}|${timestamp}|${nonce}`, 'utf8');
                const signature = crypto.sign(null, payloadToSign, devicePrivateKeyPem).toString('base64url');
                try {
                    const res = await fetchJsonWithTimeout(
                        `${baseUrl}/api/workstation/refresh`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                            body: JSON.stringify({
                                installationId: stored.installationId,
                                machineId: lic.machineId,
                                licenseKey: lic.key,
                                refreshToken,
                                timestamp,
                                nonce,
                                signature,
                            }),
                        },
                        ENROLLMENT_HTTP_TIMEOUT_MS
                    );

                    if (res.ok && res.data?.refreshed === true && typeof res.data.workstation_jwt === 'string') {
                        const jwtDiag = validateNasJwtClaims(res.data.workstation_jwt);
                        if (jwtDiag.status !== 'valid') {
                            return { refreshed: false, errorCode: 'INVALID_ISSUED_JWT', error: `Issued workstation JWT rejected: ${jwtDiag.detail}` };
                        }

                        const nextRefreshEnc = typeof res.data.refresh_token === 'string' && res.data.refresh_token.trim()
                            ? encryptPrivilegedSecret(res.data.refresh_token.trim())
                            : stored.refreshTokenEnc;

                        writeStoredEnrollment({
                            ...stored,
                            refreshTokenEnc: nextRefreshEnc,
                            refreshExpiresAt: res.data.refresh_expires_at || stored.refreshExpiresAt || null,
                            lastRefreshedAt: new Date().toISOString(),
                            enrollmentServiceUrl: baseUrl,
                        });
                        lastKnownEnrollmentEndpoint = baseUrl;

                        saveSupabaseConfig({ nasJwtToken: res.data.workstation_jwt });
                        await ensureNasReadyForAuth(2500);
                        return { refreshed: true };
                    }

                    const code = String(res.data?.error_code || '');
                    if (code === 'WORKSTATION_REVOKED' || code === 'REFRESH_EXPIRED' || code === 'INVALID_REFRESH_TOKEN' || code === 'REAUTHENTICATION_REQUIRED') {
                        if (code === 'WORKSTATION_REVOKED') {
                            clearWorkstationEnrollment();
                            try { saveSupabaseConfig({ nasJwtToken: '' }); } catch {}
                        }
                        return {
                            refreshed: false,
                            revoked: code === 'WORKSTATION_REVOKED',
                            errorCode: code,
                            error: res.data?.message || 'Workstation credentials expired or revoked.',
                        };
                    }
                } catch {
                    // Try next enrollment endpoint candidate
                }
            }

            return { refreshed: false, errorCode: 'ENROLLMENT_UNREACHABLE', error: 'Could not reach TrueNAS token refresh service.' };
        } catch (err: any) {
            return { refreshed: false, errorCode: 'REFRESH_ERROR', error: err?.message || 'Workstation refresh failed.' };
        } finally {
            inFlightRefresh = null;
        }
    })();

    return inFlightRefresh;
}

/**
 * Transparently enrolls an unprovisioned (or expired) workstation during
 * normal operator sign-in — authenticating the staff member via TrueNAS
 * `erp_authenticate_operator`, persisting the short-lived device JWT + refresh
 * token inside OS `safeStorage`, and returning the verified operator session.
 */
export async function enrollWorkstationOnLogin(params: {
    username: string;
    password: string;
}): Promise<WorkstationLoginEnrollResult> {
    if (!isSafeStorageAvailable()) {
        return {
            attempted: false,
            authenticated: false,
            errorCode: 'SAFESTORAGE_UNAVAILABLE',
            error: 'OS secure storage (Keychain / DPAPI) is unavailable on this workstation.',
        };
    }

    const lic = isLicensed();
    if (!lic.valid || !lic.key) {
        return {
            attempted: false,
            authenticated: false,
            errorCode: 'LICENSE_REQUIRED',
            error: 'A valid hardware-bound license key is required before enrolling this workstation.',
        };
    }

    const endpoints = getPrioritizedEnrollmentEndpoints();
    if (endpoints.length === 0) {
        return {
            attempted: false,
            authenticated: false,
            errorCode: 'ENROLLMENT_UNAVAILABLE',
            error: 'No TrueNAS enrollment endpoint is configured for this runtime.',
        };
    }

    let identity: ReturnType<typeof ensureWorkstationDeviceIdentity>;
    try {
        identity = ensureWorkstationDeviceIdentity();
    } catch (err: any) {
        return {
            attempted: false,
            authenticated: false,
            errorCode: 'DEVICE_IDENTITY_ERROR',
            error: err?.message || 'Could not initialize workstation device identity.',
        };
    }

    const appVersion = typeof app?.getVersion === 'function' ? app.getVersion() : '1.9.2';
    const platform = `${process.platform}-${process.arch}`;
    let sawDisabledOrNotFound = false;

    for (const baseUrl of endpoints) {
        try {
            const res = await fetchJsonWithTimeout(
                `${baseUrl}/api/workstation/login-enroll`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({
                        username: params.username,
                        password: params.password,
                        machineId: identity.machineId,
                        installationId: identity.installationId,
                        licenseKey: lic.key,
                        devicePublicKeyPem: identity.devicePublicKeyPem,
                        appVersion,
                        platform,
                    }),
                },
                ENROLLMENT_HTTP_TIMEOUT_MS
            );

            if (res.status === 404 || res.data?.error_code === 'ENROLLMENT_DISABLED') {
                sawDisabledOrNotFound = true;
                continue;
            }

            if (res.ok && res.data?.authenticated === true && res.data?.session_token && res.data?.user && typeof res.data?.workstation_jwt === 'string') {
                const jwtDiag = validateNasJwtClaims(res.data.workstation_jwt);
                if (jwtDiag.status !== 'valid') {
                    return {
                        attempted: true,
                        authenticated: false,
                        errorCode: 'INVALID_ISSUED_JWT',
                        error: `Server issued an invalid workstation JWT: ${jwtDiag.detail}`,
                    };
                }

                const refreshTokenEnc = typeof res.data.refresh_token === 'string' && res.data.refresh_token.trim()
                    ? encryptPrivilegedSecret(res.data.refresh_token.trim())
                    : undefined;

                writeStoredEnrollment({
                    ...identity.record,
                    refreshTokenEnc,
                    refreshExpiresAt: res.data.refresh_expires_at || null,
                    enrollmentId: typeof res.data.enrollment_id === 'number' ? res.data.enrollment_id : null,
                    enrolledAt: new Date().toISOString(),
                    lastRefreshedAt: new Date().toISOString(),
                    enrollmentServiceUrl: baseUrl,
                });
                lastKnownEnrollmentEndpoint = baseUrl;

                // Persist the newly issued device-bound JWT encrypted inside OS safeStorage
                saveSupabaseConfig({ nasJwtToken: res.data.workstation_jwt });
                await ensureNasReadyForAuth(2500);

                return {
                    attempted: true,
                    authenticated: true,
                    sessionToken: res.data.session_token,
                    expiresAt: res.data.expires_at,
                    user: res.data.user,
                    enrollmentId: res.data.enrollment_id,
                };
            }

            const code = String(res.data?.error_code || '');
            if (code === 'INVALID_CREDENTIALS' || code === 'AUTH_RATE_LIMITED' || code === 'WORKSTATION_REVOKED' || code === 'INVALID_LICENSE' || code === 'ACCOUNT_INACTIVE') {
                return {
                    attempted: true,
                    authenticated: false,
                    errorCode: code,
                    error: res.data?.message || 'Authentication failed.',
                };
            }
        } catch {
            // Try next candidate endpoint
        }
    }

    if (sawDisabledOrNotFound) {
        return {
            attempted: true,
            authenticated: false,
            errorCode: 'SERVER_ENROLLMENT_NOT_DEPLOYED',
            error: `TrueNAS host is reachable (${getRuntimeEnvironment()}), but the automatic workstation enrollment service (Migration 010) is not enabled on the server yet.`,
        };
    }

    return {
        attempted: true,
        authenticated: false,
        errorCode: 'ENROLLMENT_UNREACHABLE',
        error: 'Could not reach TrueNAS automatic enrollment service.',
    };
}
