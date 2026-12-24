/**
 * ═══════════════════════════════════════════════════════════════════════════
 * electron/field-encryption.ts — Versioned AES-256-GCM Field-Level Encryption
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * CRYPTOGRAPHIC SPECIFICATION (Version 3 — New Writes):
 *   - Cipher: AES-256-GCM (Authenticated Encryption with Associated Data)
 *   - Nonce: Cryptographically random 12-byte IV per record (NIST SP 800-38D)
 *   - Salt: Cryptographically random 16-byte salt per record
 *   - Key Derivation: HKDF-SHA256 (RFC 5869) deriving a 32-byte record key
 *     from Master Key + per-record Salt with info 'lesoft-field-encryption-v3'.
 *   - Tag: 16-byte authentication tag verified on every decryption.
 *   - Format: e3:<base64( salt[16] + iv[12] + authTag[16] + ciphertext )>
 *
 * BACKWARD COMPATIBILITY:
 *   - e1: format (AES-256-GCM, static salt HMAC-SHA256 key, IV[12] + Tag[16] + Ciphertext)
 *     is fully supported for decryption of existing records.
 *   - e2: format (legacy AES-256-CBC, IV[16] + Ciphertext) is supported for decryption.
 *   - Plaintext / unencrypted values are returned as-is.
 *   - New writes use ONLY the e3: format.
 *
 * COLUMNS EXCLUDED FROM ENCRYPTION (Structural / Relational):
 *   - id, foreign keys (*_id), auth_id, timestamps, booleans, search keys.
 * ═══════════════════════════════════════════════════════════════════════════
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import {
    encryptStandardSecret,
    decryptStandardSecret,
    getUserDataPath
} from './secure-storage';

const CIPHER_GCM    = 'aes-256-gcm';
const V3_PREFIX     = 'e3:';
const V1_PREFIX     = 'e1:';
const V2_CBC_PREFIX = 'e2:';

const SALT_LEN = 16;
const IV_LEN   = 12;
const TAG_LEN  = 16;
const HKDF_INFO = Buffer.from('lesoft-field-encryption-v3', 'utf-8');

const MASTER_SEED_FILE = '.field-master-seed.key';
const LEGACY_SALT = crypto.createHash('sha256').update('lesoft-e2e-salt-v1').digest();
const SHARED_V3_SALT = crypto.createHash('sha256').update('lesoft-field-master-v3-shared').digest();

// In-memory keys
let _masterKey: Buffer | null = null;
let _fallbackV3Keys: Buffer[] = [];
let _legacyE1Key: Buffer | null = null;
let _legacyE1Keys: Buffer[] = [];
let _usingTestKeys = false;
let _lastUserDataPath: string | null = null;

export interface DecryptionFailureDiagnostics {
    totalFailures: number;
    e1Failures: number;
    e2Failures: number;
    e3Failures: number;
    affectedFields: Record<string, number>;
    lastFailureReason: string | null;
}

const _decryptionDiagnostics: DecryptionFailureDiagnostics = {
    totalFailures: 0,
    e1Failures: 0,
    e2Failures: 0,
    e3Failures: 0,
    affectedFields: {},
    lastFailureReason: null,
};

function recordDecryptionFailure(format: 'e1' | 'e2' | 'e3', reason: string, fieldName?: string): void {
    _decryptionDiagnostics.totalFailures += 1;
    if (format === 'e1') _decryptionDiagnostics.e1Failures += 1;
    else if (format === 'e2') _decryptionDiagnostics.e2Failures += 1;
    else _decryptionDiagnostics.e3Failures += 1;
    if (fieldName) {
        _decryptionDiagnostics.affectedFields[fieldName] = (_decryptionDiagnostics.affectedFields[fieldName] || 0) + 1;
    }
    _decryptionDiagnostics.lastFailureReason = reason;
}

export function getDecryptionFailureDiagnostics(): DecryptionFailureDiagnostics {
    return {
        totalFailures: _decryptionDiagnostics.totalFailures,
        e1Failures: _decryptionDiagnostics.e1Failures,
        e2Failures: _decryptionDiagnostics.e2Failures,
        e3Failures: _decryptionDiagnostics.e3Failures,
        affectedFields: { ..._decryptionDiagnostics.affectedFields },
        lastFailureReason: _decryptionDiagnostics.lastFailureReason,
    };
}

export function resetDecryptionFailureDiagnostics(): void {
    _decryptionDiagnostics.totalFailures = 0;
    _decryptionDiagnostics.e1Failures = 0;
    _decryptionDiagnostics.e2Failures = 0;
    _decryptionDiagnostics.e3Failures = 0;
    _decryptionDiagnostics.affectedFields = {};
    _decryptionDiagnostics.lastFailureReason = null;
}

function decryptConfigSecret(value: unknown): string {
    if (!value || typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    try {
        return trimmed.startsWith('enc:v1:') ? decryptStandardSecret(trimmed) : trimmed;
    } catch {
        return '';
    }
}

interface WorkspaceKeyMaterials {
    explicitSecret: string;
    legacySecret: string;
    anonKey: string;
    nasAnonKey: string;
}

/**
 * Retrieves shared workspace field-encryption key material from environment
 * or DPAPI-protected configuration. Primary encryption fails closed unless an
 * explicit workspace master key (`LE_FIELD_ENCRYPTION_KEY` or `fieldEncryptionKey`)
 * is configured. Public `anonKey`/`nasAnonKey` are retained only as optional
 * legacy E1/E2 or machine-seed (`e3:` + `.field-master-seed.key`) read inputs.
 */
function readWorkspaceKeyMaterials(): WorkspaceKeyMaterials {
    const envSecret = typeof process.env.LE_FIELD_ENCRYPTION_KEY === 'string'
        ? process.env.LE_FIELD_ENCRYPTION_KEY.trim()
        : '';
    const envLegacySecret = typeof process.env.LE_LEGACY_FIELD_ENCRYPTION_KEY === 'string'
        ? process.env.LE_LEGACY_FIELD_ENCRYPTION_KEY.trim()
        : '';

    let cfgSecret = '';
    let cfgLegacySecret = '';
    let anonKey = '';
    let nasAnonKey = '';
    try {
        const cfgPath = path.join(getUserDataPath(), 'supabase-config.json');
        if (fs.existsSync(cfgPath)) {
            const raw = fs.readFileSync(cfgPath, 'utf-8');
            const cfg = JSON.parse(raw);
            cfgSecret = decryptConfigSecret(cfg?.fieldEncryptionKey);
            cfgLegacySecret = decryptConfigSecret(cfg?.legacyFieldEncryptionKey);
            anonKey = decryptConfigSecret(cfg?.anonKey);
            nasAnonKey = decryptConfigSecret(cfg?.nasAnonKey);
        }
    } catch {}

    return {
        explicitSecret: envSecret || cfgSecret,
        legacySecret: envLegacySecret || cfgLegacySecret,
        anonKey,
        nasAnonKey,
    };
}

/**
 * Reads an existing machine-protected master seed if one was created by an older build.
 * Never creates a new per-machine seed so fresh workstations share a deterministic workspace key.
 */
function readExistingMachineMasterSeed(): Buffer | null {
    const keyPath = path.join(getUserDataPath(), MASTER_SEED_FILE);
    if (!fs.existsSync(keyPath)) {
        return null;
    }
    try {
        const fileContent = fs.readFileSync(keyPath, 'utf-8');
        const decryptedHex = decryptStandardSecret(fileContent);
        const seedBuf = Buffer.from(decryptedHex, 'hex');
        if (seedBuf.length === 32) {
            return seedBuf;
        }
    } catch (err) {
        console.warn('[FieldEncryption] Error reading legacy protected master seed:', err);
    }
    return null;
}

function deriveSharedV3Key(secretMaterial: string): Buffer {
    return Buffer.from(
        crypto.hkdfSync(
            'sha256',
            Buffer.from(secretMaterial, 'utf-8'),
            SHARED_V3_SALT,
            Buffer.from('lesoft-field-master-v3', 'utf-8'),
            32
        )
    );
}

function deriveLegacyMachineV3Key(machineSeed: Buffer, licenseKey: string): Buffer {
    const ikm = Buffer.concat([
        machineSeed,
        Buffer.from(licenseKey || 'lesoft-v3-root', 'utf-8')
    ]);
    const masterSalt = crypto.createHash('sha256').update(machineSeed).digest();
    return Buffer.from(crypto.hkdfSync('sha256', ikm, masterSalt, Buffer.from('lesoft-field-master-v3', 'utf-8'), 32));
}

function pushUniqueKey(target: Buffer[], key: Buffer | null): void {
    if (!key || key.length === 0) return;
    if (!target.some((existing) => existing.equals(key))) {
        target.push(key);
    }
}

/**
 * Initializes the shared multi-workstation field encryption key and fallback
 * decryption keyring (supporting key rotation, legacy machine-local e3:, e1:, e2:).
 * Fails closed unless an explicit non-public `LE_FIELD_ENCRYPTION_KEY` or
 * `fieldEncryptionKey` is provisioned in environment or workstation config.
 */
export function initEncryptionKey(): void {
    const userDataPath = getUserDataPath();
    const { explicitSecret, legacySecret, anonKey, nasAnonKey } = readWorkspaceKeyMaterials();
    if (!explicitSecret) {
        _masterKey = null;
        _fallbackV3Keys = [];
        _legacyE1Key = null;
        _legacyE1Keys = [];
        _usingTestKeys = false;
        _lastUserDataPath = null;
        throw new Error(
            'Field encryption key is not configured. Provision a shared fieldEncryptionKey (or LE_FIELD_ENCRYPTION_KEY) across authorized workstations.'
        );
    }

    // 1. Primary shared V3 master key (derived solely from explicit shared workspace secret)
    _masterKey = deriveSharedV3Key(explicitSecret);
    _lastUserDataPath = userDataPath;
    _usingTestKeys = false;

    // 2. Legacy V3 decryption-only keys (never used to encrypt new data)
    //    Includes optional rotated/migration key material and existing machine-local
    //    .field-master-seed.key derivations when that local seed file exists.
    const fallbackV3: Buffer[] = [];
    if (legacySecret && legacySecret !== explicitSecret) {
        pushUniqueKey(fallbackV3, deriveSharedV3Key(legacySecret));
    }
    const existingMachineSeed = readExistingMachineMasterSeed();
    if (existingMachineSeed) {
        if (legacySecret) {
            pushUniqueKey(fallbackV3, deriveLegacyMachineV3Key(existingMachineSeed, legacySecret));
        }
        if (anonKey) {
            pushUniqueKey(fallbackV3, deriveLegacyMachineV3Key(existingMachineSeed, anonKey));
        }
        if (nasAnonKey) {
            pushUniqueKey(fallbackV3, deriveLegacyMachineV3Key(existingMachineSeed, nasAnonKey));
        }
        pushUniqueKey(fallbackV3, deriveLegacyMachineV3Key(existingMachineSeed, 'lesoft-v3-root'));
    }
    _fallbackV3Keys = fallbackV3.filter((k) => !k.equals(_masterKey!));

    // 3. Legacy E1/E2 decryption-only keys where legacy key material exists
    const legacyE1List: Buffer[] = [];
    for (const ikm of [explicitSecret, legacySecret, anonKey, nasAnonKey]) {
        if (ikm) {
            pushUniqueKey(legacyE1List, crypto.createHmac('sha256', LEGACY_SALT).update(ikm).digest());
        }
    }
    if (existingMachineSeed) {
        pushUniqueKey(legacyE1List, crypto.createHmac('sha256', LEGACY_SALT).update('default-lesoft-key').digest());
    }
    _legacyE1Key = legacyE1List[0] || null;
    _legacyE1Keys = legacyE1List;

    console.log('[Encryption] Multi-workstation field encryption keyring initialized.');
}

/**
 * Refreshes encryption keys from updated configuration without overriding active test keys.
 */
export function refreshEncryptionKeyIfInitialized(): void {
    if (_usingTestKeys) return;
    if (_masterKey) {
        initEncryptionKey();
    }
}

/**
 * Ensures non-test keys stay synchronized with the active userData configuration directory.
 */
function ensureKeysReady(): void {
    if (_usingTestKeys) return;
    const currentUserData = getUserDataPath();
    if (!_masterKey || _lastUserDataPath !== currentUserData) {
        initEncryptionKey();
    }
}

/**
 * Retrieves the master key, initializing it if necessary.
 */
function getMasterKey(): Buffer {
    ensureKeysReady();
    return _masterKey!;
}

/**
 * Retrieves ordered V3 decryption candidate keys (shared workspace key first, then fallbacks).
 */
function getV3DecryptionKeys(): Buffer[] {
    ensureKeysReady();
    const keys: Buffer[] = [];
    if (_masterKey) pushUniqueKey(keys, _masterKey);
    for (const k of _fallbackV3Keys) pushUniqueKey(keys, k);
    return keys;
}

/**
 * Retrieves legacy E1/E2 decryption keys for backward-compatible decryption.
 */
function getLegacyE1DecryptionKeys(): Buffer[] {
    ensureKeysReady();
    const keys: Buffer[] = [];
    if (_legacyE1Key) pushUniqueKey(keys, _legacyE1Key);
    for (const k of _legacyE1Keys) pushUniqueKey(keys, k);
    return keys;
}

/**
 * For testing: manually set or clear the master key and legacy key.
 */
export function _setKeysForTesting(masterKey: Buffer | null, legacyKey?: Buffer | null): void {
    _masterKey = masterKey;
    _fallbackV3Keys = [];
    _lastUserDataPath = null;
    if (legacyKey !== undefined) {
        _legacyE1Key = legacyKey;
        _legacyE1Keys = legacyKey ? [legacyKey] : [];
        _usingTestKeys = true;
    } else if (masterKey) {
        _legacyE1Key = crypto.createHmac('sha256', LEGACY_SALT).update(masterKey).digest();
        _legacyE1Keys = [_legacyE1Key];
        _usingTestKeys = true;
    } else {
        _legacyE1Key = null;
        _legacyE1Keys = [];
        _usingTestKeys = false;
    }
}

export function clearEncryptionKey(): void {
    _masterKey = null;
    _fallbackV3Keys = [];
    _legacyE1Key = null;
    _legacyE1Keys = [];
    _usingTestKeys = false;
    _lastUserDataPath = null;
    console.log('[Encryption] Keys cleared from memory.');
}

// ─────────────────────────────────────────────────────────────────────────────
// Core Encrypt / Decrypt
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Encrypts a single field using Version 3 (AES-256-GCM + random per-record salt + random nonce).
 *
 * All new writes strictly use this format.
 */
export function encryptField(text: string): string {
    if (!text) return text || '';
    if (typeof text === 'string' && (text.startsWith(V3_PREFIX) || text.startsWith(V1_PREFIX) || text.startsWith(V2_CBC_PREFIX))) {
        return text; // Already encrypted; prevent double-encryption
    }
    const masterKey = getMasterKey();

    try {
        // Random 16-byte salt and 12-byte nonce per record
        const salt = crypto.randomBytes(SALT_LEN);
        const iv   = crypto.randomBytes(IV_LEN);

        // Derive unique record key using HKDF-SHA256
        const recordKey = Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO, 32));

        const cipher = crypto.createCipheriv(CIPHER_GCM, recordKey, iv);
        const ciphertextBuf = Buffer.concat([
            cipher.update(text, 'utf8'),
            cipher.final()
        ]);
        const tag = cipher.getAuthTag();

        // Binary layout: [Salt (16)] + [IV (12)] + [AuthTag (16)] + [Ciphertext (N)]
        const combined = Buffer.concat([salt, iv, tag, ciphertextBuf]);
        return `${V3_PREFIX}${combined.toString('base64')}`;
    } catch (e) {
        console.error('[Encrypt] V3 GCM encryption failed:', e);
        throw e;
    }
}

/**
 * Decrypts an encrypted field string.
 *
 * Seamlessly handles:
 *   - e3: (Version 3 AES-256-GCM with per-record salt + nonce)
 *   - e1: (Legacy AES-256-GCM with static salt)
 *   - e2: (Legacy AES-256-CBC)
 *   - Plaintext (returned unmodified)
 */
function decryptFieldInternal(encryptedText: string | null, fieldName?: string): string {
    if (!encryptedText || typeof encryptedText !== 'string') {
        return encryptedText || '';
    }

    // ── Handle CURRENT format: e3:<base64(salt[16] + iv[12] + tag[16] + ciphertext)> ─
    if (encryptedText.startsWith(V3_PREFIX)) {
        try {
            const candidateKeys = getV3DecryptionKeys();
            const combined = Buffer.from(encryptedText.slice(V3_PREFIX.length), 'base64');

            if (combined.length < SALT_LEN + IV_LEN + TAG_LEN) {
                console.warn('[Decrypt e3] Payload length too short.');
                recordDecryptionFailure('e3', 'malformed_e3_payload', fieldName);
                return encryptedText;
            }

            const salt       = combined.subarray(0, SALT_LEN);
            const iv         = combined.subarray(SALT_LEN, SALT_LEN + IV_LEN);
            const tag        = combined.subarray(SALT_LEN + IV_LEN, SALT_LEN + IV_LEN + TAG_LEN);
            const ciphertext = combined.subarray(SALT_LEN + IV_LEN + TAG_LEN);

            for (const masterKey of candidateKeys) {
                try {
                    const recordKey = Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO, 32));
                    const decipher = crypto.createDecipheriv(CIPHER_GCM, recordKey, iv);
                    decipher.setAuthTag(tag);
                    return decipher.update(ciphertext).toString('utf8') + decipher.final('utf8');
                } catch {
                    // Try next key in the workspace/legacy keyring
                }
            }

            console.warn('[Decrypt e3] GCM authentication verification failed (tampered ciphertext or invalid key).');
            recordDecryptionFailure('e3', 'e3_auth_or_key_mismatch', fieldName);
            return encryptedText;
        } catch {
            console.warn('[Decrypt e3] GCM authentication verification failed (tampered ciphertext or invalid key).');
            recordDecryptionFailure('e3', 'e3_auth_or_key_mismatch', fieldName);
            return encryptedText;
        }
    }

    // ── Handle LEGACY format: e1:<base64(iv[12] + tag[16] + ciphertext)> ─────────────
    if (encryptedText.startsWith(V1_PREFIX)) {
        try {
            const legacyKeys = getLegacyE1DecryptionKeys();
            const combined = Buffer.from(encryptedText.slice(V1_PREFIX.length), 'base64');

            if (combined.length < IV_LEN + TAG_LEN) {
                console.warn('[Decrypt e1] Payload length too short.');
                recordDecryptionFailure('e1', 'malformed_e1_payload', fieldName);
                return encryptedText;
            }

            const iv         = combined.subarray(0, IV_LEN);
            const tag        = combined.subarray(IV_LEN, IV_LEN + TAG_LEN);
            const ciphertext = combined.subarray(IV_LEN + TAG_LEN);

            for (const legacyKey of legacyKeys) {
                try {
                    const decipher = crypto.createDecipheriv(CIPHER_GCM, legacyKey, iv);
                    decipher.setAuthTag(tag);
                    return decipher.update(ciphertext).toString('utf8') + decipher.final('utf8');
                } catch {
                    // Try next legacy key
                }
            }

            console.warn('[Decrypt e1] GCM auth failed — key mismatch or tampered data.');
            recordDecryptionFailure('e1', 'e1_key_mismatch_or_missing_legacy_key', fieldName);
            return encryptedText;
        } catch {
            console.warn('[Decrypt e1] GCM auth failed — key mismatch or tampered data.');
            recordDecryptionFailure('e1', 'e1_key_mismatch_or_missing_legacy_key', fieldName);
            return encryptedText;
        }
    }

    // ── Handle LEGACY format: e2:iv:ciphertext (AES-256-CBC) ─────────────────────────
    if (encryptedText.startsWith(V2_CBC_PREFIX)) {
        try {
            const legacyKeys = getLegacyE1DecryptionKeys();
            const parts = encryptedText.split(':');
            if (parts.length !== 3) {
                recordDecryptionFailure('e2', 'malformed_e2_payload', fieldName);
                return encryptedText;
            }
            const iv = Buffer.from(parts[1], 'hex');
            for (const legacyKey of legacyKeys) {
                try {
                    const decipher = crypto.createDecipheriv('aes-256-cbc', legacyKey, iv);
                    let decrypted = decipher.update(parts[2], 'hex', 'utf8');
                    decrypted += decipher.final('utf8');
                    return decrypted;
                } catch {
                    // Try next legacy key
                }
            }
            console.error('[Decrypt e2] CBC decryption failed: key mismatch.');
            recordDecryptionFailure('e2', 'e2_key_mismatch_or_missing_legacy_key', fieldName);
            return encryptedText;
        } catch (e) {
            console.error('[Decrypt e2] CBC decryption failed:', (e as Error).message);
            recordDecryptionFailure('e2', 'e2_key_mismatch_or_missing_legacy_key', fieldName);
            return encryptedText;
        }
    }

    // Plaintext (not encrypted) — return as-is
    return encryptedText;
}

export function decryptField(encryptedText: string | null): string {
    return decryptFieldInternal(encryptedText);
}

// ── Columns that must NEVER be encrypted (structural) ─────────────────────────
const SKIP_KEYS = new Set([
    'id', 'auth_id', 'user_id', 'employee_id', 'customer_id', 'bill_id',
    'bill_item_id', 'salesman_id', 'make_order_id', 'supplier_id', 'variant_id', 'category_id',
    'group_id', 'order_id', 'sender_id', 'receiver_id', 'product_id',
    'created_at', 'updated_at', 'last_active', 'date', 'check_in', 'check_out',
    'from_date', 'to_date', 'month', 'delivery_date', 'paid_at', 'invoice_date',
    'is_active', 'email_confirm', 'is_read', 'is_online', 'is_visible',
    'password_hash', // already hashed
    'permissions',   // JSONB
    'le_local_id',   // mysql sync key

    // Linkages, Bounded Varchar Columns, and Search Keys (PlainText for indexability and varchar bounds)
    'username',
    'full_name',
    'role',
    'user_role',
    'invoice_number',
    'order_number',
    'quote_number',
    'quote_date',
    'valid_until',
    'reference_bill_no',
    'sku',
    'code',
    'product_code',
    'spec_code',
    'name',
    'phone',
    'email',
    'product_name',
    'customer_name',
    'designer_name',
    'salesperson_name',
    'factory_manager_name',
    'color_name',
    'color_code',
    'fabric_color',
    'wood_finish',
    'size_dimensions',
    'unit',
    'category',
    'platform',
    'status',
    'from_state',
    'to_state',
    'approval_status',
    'admin_approval_status',
    'admin_approval_requested_by',
    'admin_approval_decision_by',
    'payment_status',
    'payment_method',
    'payment_ref',
    'discount_type',
    'max_discount_type',
    'priority',
    'current_stage',
    'action',
    'action_type',
    'table_name',
    'record_id',
    'doc_type',
    'document_id',
    'document_type',
    'entity_type',
    'entry_number',
    'voucher_no',
    'reference',
    'reference_id',
    'reference_no',
    'natural_key',
    'source_id',
    'installation_id',
    'connection_state',
    'session_status',
    'app_version',
    'protocol_version',
    'currency',
    'voucher_type',
    'transaction_type',
    'valuation_method',
    'unit_of_measure',
    'relationship_type',
    'last_replicated_id',
    'created_by',
    'approved_by',
    'acted_by',
    'changed_by',
    'received_by',
    'type',
    'device_type',
    'employee_code',
    'crm_state',
    'client_ip',
    'ip_address',
    'outbox_operation_id'
]);

// ── Bulk object encrypt / decrypt ──────────────────────────────────────────────

export function encryptObject(obj: Record<string, any>): Record<string, any> {
    if (!obj || typeof obj !== 'object') return obj;
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v === null || v === undefined || SKIP_KEYS.has(k)) {
            result[k] = v;
        } else if (typeof v === 'string' && v.length > 0) {
            result[k] = encryptField(v);
        } else if (typeof v === 'number') {
            result[k] = v;
        } else if (typeof v === 'boolean') {
            result[k] = v;
        } else if (typeof v === 'object') {
            result[k] = encryptField(JSON.stringify(v));
        } else {
            result[k] = v;
        }
    }
    return result;
}

export function isEncryptedEnvelope(value: unknown): boolean {
    return typeof value === 'string'
        && (value.startsWith(V3_PREFIX) || value.startsWith(V1_PREFIX) || value.startsWith(V2_CBC_PREFIX));
}

export function decryptObject(obj: Record<string, any>): Record<string, any> {
    if (!obj || typeof obj !== 'object') return obj;
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
        if (isEncryptedEnvelope(v)) {
            const plain = decryptFieldInternal(v, k);
            if (plain.startsWith('{') || plain.startsWith('[')) {
                try { result[k] = JSON.parse(plain); } catch { result[k] = plain; }
            } else if (!isNaN(Number(plain)) && plain.trim() !== '') {
                result[k] = Number(plain);
            } else {
                result[k] = plain;
            }
        } else {
            result[k] = v;
        }
    }
    return result;
}

export interface RecordDecryptionHealthReport {
    totalRows: number;
    undecryptableRows: number;
    undecryptableFieldCount: number;
    affectedFields: string[];
    formats: { e1: number; e2: number; e3: number };
    requiresLegacyKeyMigration: boolean;
}

/**
 * Inspects records safely without mutating, re-encrypting, or exposing key/ciphertext data.
 * Detects historical e1:/e2:/e3: fields that failed decryption with active keys.
 */
export function inspectRecordDecryptionHealth(
    rows: Record<string, any>[],
    fieldsToCheck?: string[]
): RecordDecryptionHealthReport {
    const affectedFieldSet = new Set<string>();
    const formats = { e1: 0, e2: 0, e3: 0 };
    let undecryptableRows = 0;
    let undecryptableFieldCount = 0;

    for (const row of rows || []) {
        if (!row || typeof row !== 'object') continue;
        const decrypted = decryptObject(row);
        let rowHasFailure = false;
        const keys = fieldsToCheck && fieldsToCheck.length > 0 ? fieldsToCheck : Object.keys(decrypted);
        for (const k of keys) {
            const val = decrypted[k];
            if (isEncryptedEnvelope(val)) {
                rowHasFailure = true;
                undecryptableFieldCount += 1;
                affectedFieldSet.add(k);
                if (val.startsWith(V1_PREFIX)) formats.e1 += 1;
                else if (val.startsWith(V2_CBC_PREFIX)) formats.e2 += 1;
                else if (val.startsWith(V3_PREFIX)) formats.e3 += 1;
            }
        }
        if (rowHasFailure) undecryptableRows += 1;
    }

    return {
        totalRows: Array.isArray(rows) ? rows.length : 0,
        undecryptableRows,
        undecryptableFieldCount,
        affectedFields: Array.from(affectedFieldSet),
        formats,
        requiresLegacyKeyMigration: undecryptableFieldCount > 0,
    };
}

/**
 * Safely migrates a single historical record to current shared e3: encryption ONLY
 * when every encrypted field in the record decrypts cleanly. Refuses mutation
 * when any field remains undecryptable so ciphertext is never corrupted.
 */
export function reencryptMigratedRecord(
    row: Record<string, any>
): { success: true; record: Record<string, any> } | { success: false; undecryptableFields: string[]; error: string } {
    const health = inspectRecordDecryptionHealth([row]);
    if (health.undecryptableFieldCount > 0) {
        return {
            success: false,
            undecryptableFields: health.affectedFields,
            error: `Refusing re-encryption: ${health.undecryptableFieldCount} field(s) remain undecryptable without required legacy key material (${health.affectedFields.join(', ')}).`,
        };
    }
    const decrypted = decryptObject(row);
    return {
        success: true,
        record: encryptObject(decrypted),
    };
}

/** Decrypt an array of rows */
export function decryptRows(rows: Record<string, any>[]): Record<string, any>[] {
    if (!rows || !Array.isArray(rows)) return [];
    return rows.map(decryptObject);
}

/** 
 * Non-blocking Decrypt for large datasets. 
 */
export async function decryptRowsAsync(rows: Record<string, any>[], chunkSize: number = 200): Promise<Record<string, any>[]> {
    if (!rows || !Array.isArray(rows)) return [];
    const result: Record<string, any>[] = [];
    for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        result.push(...chunk.map(decryptObject));
        await new Promise(resolve => setImmediate(resolve));
    }
    return result;
}

/** 
 * Non-blocking Encrypt for large datasets. 
 */
export async function encryptRowsAsync(rows: Record<string, any>[], chunkSize: number = 200): Promise<Record<string, any>[]> {
    if (!rows || !Array.isArray(rows)) return [];
    const result: Record<string, any>[] = [];
    for (let i = 0; i < rows.length; i += chunkSize) {
        const chunk = rows.slice(i, i + chunkSize);
        result.push(...chunk.map(encryptObject));
        await new Promise(resolve => setImmediate(resolve));
    }
    return result;
}

/** Encrypt object but keep certain keys plaintext (for search indices) */
export function encryptObjectPartial(
    obj: Record<string, any>,
    keepPlain: string[] = []
): Record<string, any> {
    if (!obj || typeof obj !== 'object') return obj;
    const extraSkip = new Set([...SKIP_KEYS, ...keepPlain]);
    const result: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v === null || v === undefined || extraSkip.has(k)) {
            result[k] = v;
        } else if (typeof v === 'string' && v.length > 0) {
            result[k] = encryptField(v);
        } else if (typeof v === 'number') {
            result[k] = v;
        } else if (typeof v === 'boolean') {
            result[k] = v;
        } else if (typeof v === 'object') {
            result[k] = encryptField(JSON.stringify(v));
        } else {
            result[k] = v;
        }
    }
    return result;
}
