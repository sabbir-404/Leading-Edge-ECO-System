# Workstation Field-Encryption Key Provisioning Guide (`BLK-11`)

- **Date:** 2026-11-27
- **Blocker:** `BLK-11` (Workstation Encryption-Key Provisioning & Legacy Record Health Verification)
- **Authoritative Source Modules:**
  - [electron/field-encryption.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/field-encryption.ts) (`readWorkspaceKeyMaterials`, `initEncryptionKey`, `getDecryptionFailureDiagnostics`, `inspectRecordDecryptionHealth`, `reencryptMigratedRecord`)
  - [electron/supabase.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/supabase.ts) (`resolveConfigReadSource`, `loadConfig`, `saveSupabaseConfig`)
  - [electron/secure-storage.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/secure-storage.ts) (`isSafeStorageAvailable`, `encryptStandardSecret`, `decryptStandardSecret`)
  - [electron/ipc-handlers.ts](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/electron/ipc-handlers.ts#L3905-L3965) (`get-supabase-config`, `save-supabase-config`)

> [!CAUTION]
> **Non-Negotiable Secret Hygiene Rules:**
> - **NEVER** generate a replacement production encryption key for existing encrypted production data unless executing a formal approved re-key migration.
> - **NEVER** print, echo, screenshot, or commit `LE_FIELD_ENCRYPTION_KEY`, `LE_LEGACY_FIELD_ENCRYPTION_KEY`, DPAPI `enc:v1:safeStorage:` blobs, or raw database field ciphertexts (`e1:`, `e2:`, `e3:`).
> - **NEVER** copy `supabase-config.json` or `enc:v1:safeStorage:` ciphertext from Workstation A to Workstation B — DPAPI blobs are machine/user-bound and will fail closed cleanly on another workstation.
> - **Do NOT** mutate production records while running pre-deployment health checks.

---

## 1. Obtaining the Authoritative Shared `LE_FIELD_ENCRYPTION_KEY`

1. Only an authorized **Security / Release Operator** retrieves the existing high-entropy workspace master secret (`LE_FIELD_ENCRYPTION_KEY`) from the organization's approved offline vault / password manager during workstation setup.
2. All authorized desktop workstations writing or reading shared encrypted business rows (`e3:` AES-256-GCM + HKDF-SHA256) **must receive the exact same shared secret material** (`explicitSecret`), never public Supabase/NAS `anon` keys and never freshly invented random per-PC strings.
3. If historical database rows were previously encrypted using a legacy secret (`service_role`, `anon`, or older machine seed `.field-master-seed.key`), obtain that historical secret separately as **`LE_LEGACY_FIELD_ENCRYPTION_KEY`** for read-only fallback decryption / authorized migration **only** (`_fallbackV3Keys` / `_legacyE1Keys` — never used as `_masterKey` for new writes).

---

## 2. How Local DPAPI Wrapping & Config Resolution Work

1. **Key Resolution Order (`electron/field-encryption.ts:133-163`):**
   - `explicitSecret = process.env.LE_FIELD_ENCRYPTION_KEY?.trim() || decryptConfigSecret(cfg?.fieldEncryptionKey)`
   - `legacySecret = process.env.LE_LEGACY_FIELD_ENCRYPTION_KEY?.trim() || decryptConfigSecret(cfg?.legacyFieldEncryptionKey)`
   - Canonical config path: `path.join(app.getPath('userData'), 'supabase-config.json')` (`%APPDATA%\LESOFT` or `%APPDATA%\le-soft` depending on Electron userData folder, resolved via `resolveConfigReadSource()` in `electron/supabase.ts:128-203`, which intentionally refuses ambiguous fallback if conflicting legacy files differ by SHA-256).
2. **DPAPI Wrapping Mechanics (`electron/supabase.ts:703-741` & `962-971`, `electron/secure-storage.ts:236-283`):**
   - On Windows, `saveSupabaseConfig()` invokes `resolveSecretFieldForDisk(..., mode: !isNonProductionEnvironment() || isSafeStorageAvailable() ? 'privileged' : 'standard', verifyRoundTrip: true)`.
   - `encryptStandardSecret()` calls `electronSafeStorage.encryptString(plaintext)` (Windows DPAPI `CryptProtectData` bound to the local Windows OS user/machine) and writes **`enc:v1:safeStorage:<base64>`** into `supabase-config.json` with mode `0o600`.
   - In `production` mode, if `safeStorage` is unavailable, `loadConfig()` **refuses** plaintext (`cfg.fieldEncryptionKey = ''`) (`electron/supabase.ts:731-733`).
   - On `loadConfig()` first-run migration, if a local `supabase-config.json` temporarily contains plaintext `fieldEncryptionKey` while `isSafeStorageAvailable()` is true, `loadConfig()` wraps it into `enc:v1:safeStorage:` on disk immediately (`electron/supabase.ts:723-728`).

---

## 3. Secure Provisioning Procedure Per Workstation

> **Verified UI Implementation Note:** Inspection of [src/pages/Settings/Settings.tsx](file:///F:/Code/Leading-Edge-phase1c4-jwt/LE-SOFT/src/pages/Settings/Settings.tsx#L372-L447) shows Settings UI exposes inputs for `nasJwtToken`, `cfAccessClientId`, and `cfAccessClientSecret`, **whereas `fieldEncryptionKey` is currently handled at the backend IPC / config layer (`ipc-handlers.ts:3921-3948` and `supabase.ts:962-971`) rather than a visible form box in Settings.** Use Method A or Method B locally on each target workstation:

### Method A — Authorized Electron Superadmin IPC Provisioning -> Local DPAPI (Recommended for Packaged App)
1. Back up the workstation's existing `%APPDATA%\LESOFT` and `%APPDATA%\le-soft` directories locally before upgrade/provisioning.
2. Launch `LESOFT` (`1.9.2-rc.1`) on the target workstation and sign in as an authorized **Superadmin** (`isSessionSuperadmin(session)` enforced by `save-supabase-config` in `electron/ipc-handlers.ts:3934-3965`).
3. Provision both `nasJwtToken` and `fieldEncryptionKey` **on that exact workstation** via authorized Electron provisioning helper or protected superadmin preload/IPC call (`saveSupabaseConfig({ fieldEncryptionKey: '<vault_secret>' })`) so the workstation's own `electronSafeStorage.encryptString()` immediately wraps it into `enc:v1:safeStorage:...` with round-trip verification (`verifyRoundTrip: true`), leaving **zero** plaintext on disk and **zero** clipboard/history leakage after operator sign-off.
4. Immediately clear clipboard / shell history / temporary variable buffers.

### Method B — Operator-Managed Local Process Environment (`LE_FIELD_ENCRYPTION_KEY`)
- When launched from a secured local service wrapper or enterprise secret injection mechanism without writing plaintext to disk, supply `LE_FIELD_ENCRYPTION_KEY` in process environment (`readWorkspaceKeyMaterials()` checks `process.env.LE_FIELD_ENCRYPTION_KEY` first). Avoid persistent unencrypted shell scripts or checked-in `.env` files containing production keys.

---

## 4. Validating Key Loading & Detecting Missing / Invalid Keys

### Successful Load Signals
- `initEncryptionKey()` (`electron/field-encryption.ts:221-277`) derives `_masterKey` solely via `deriveSharedV3Key(explicitSecret)` (`SHARED_V3_SALT`, `lesoft-field-master-v3`) and logs cleanly:
  `[Encryption] Multi-workstation field encryption keyring initialized.` (contains zero key material).
- Desktop IPC `get-supabase-config` (`electron/ipc-handlers.ts:3921-3922`) returns:
  - `hasFieldEncryptionKey: true`
  - `fieldEncryptionKey: "••••••••••••••••••••••••••••••••"` *(masked placeholder only; raw key never crosses to renderer)*.
- Encrypted `supabase-config.json` on that workstation contains `"fieldEncryptionKey": "enc:v1:safeStorage:..."`.

### Missing / Invalid / Cross-Machine Copied Key Detection
- **Missing Key (`explicitSecret === ''`):** `initEncryptionKey()` clears `_masterKey`, `_fallbackV3Keys`, `_legacyE1Key`, and `_legacyE1Keys`, then **fails closed** throwing:
  `Field encryption key is not configured. Provision a shared fieldEncryptionKey (or LE_FIELD_ENCRYPTION_KEY) across authorized workstations.`
- **Foreign DPAPI Ciphertext Copied Between PCs:** `decryptStandardSecret()` fails on Machine B, `decryptConfigSecret()` returns `''`, and `loadConfig()` logs `[SUPABASE] Failed to decrypt fieldEncryptionKey:` -> `initEncryptionKey()` fails closed rather than silently corrupting new records with a fallback key!
- **Conflicting Config Candidates:** `resolveConfigReadSource()` detects mismatched `%APPDATA%` candidates, sets `status: 'conflict'`, logs `Detected N conflicting legacy supabase-config.json candidates; refusing ambiguous fallback.`, and refuses ambiguous loading until resolved cleanly.
- **Non-Secret Cryptographic Failure Counters:** Call `getDecryptionFailureDiagnostics()` (`electron/field-encryption.ts:88-97`) to inspect `totalFailures`, `e1Failures`, `e2Failures`, `e3Failures`, `affectedFields`, and `lastFailureReason` cleanly with zero key disclosure.

---

## 5. Legacy Historical Record Audit (`inspectRecordDecryptionHealth()`)

Before rolling `1.9.2-rc.1` across workstations (while historical rows may still exist encrypted under retired keys such as removed `service_role` keys or old machine seeds), run a **read-only** audit on a **restored backup clone or maintenance snapshot** (never mutating live production records):

1. Initialize active keyring with target `LE_FIELD_ENCRYPTION_KEY` (first without `LE_LEGACY_FIELD_ENCRYPTION_KEY` to measure unmigrated gap, then with candidate `LE_LEGACY_FIELD_ENCRYPTION_KEY` to verify recovery capability).
2. Query representative rows (e.g., `customers`, `crm_customers`, `billing_customers`, `make_orders`, `bills`, `vouchers`, `users`) from the restored snapshot into memory and pass to `inspectRecordDecryptionHealth(rows, fieldsToCheck)` (`electron/field-encryption.ts:687-723`).
3. Inspect the returned redacted summary object (safe to log):
   ```ts
   {
     totalRows: number,
     undecryptableRows: number,
     undecryptableFieldCount: number,
     affectedFields: string[],
     formats: { e1: number, e2: number, e3: number },
     requiresLegacyKeyMigration: boolean
   }
   ```
   - `requiresLegacyKeyMigration === false` (`undecryptableFieldCount === 0`) -> Active `LE_FIELD_ENCRYPTION_KEY` alone decrypts 100% of sampled records.
   - `requiresLegacyKeyMigration === true` -> Provision `LE_LEGACY_FIELD_ENCRYPTION_KEY` read-only on workstations OR perform an authorized offline migration during maintenance (`Section 6`).

---

## 6. Handling Legacy Records & Post-Migration Readability Verification

1. **Authorized Migration Routine (`reencryptMigratedRecord(row)`):**
   - Initialize the keyring with **both** `LE_FIELD_ENCRYPTION_KEY` (`_masterKey`, `e3:` output) **and** verified `LE_LEGACY_FIELD_ENCRYPTION_KEY` (`_fallbackV3Keys` / `_legacyE1Keys`, read-only fallback input).
   - Call `reencryptMigratedRecord(row)` (`electron/field-encryption.ts:730-746`):
     - Internally runs `inspectRecordDecryptionHealth([row])` **first**.
     - **Fail-Closed Refusal:** If `health.undecryptableFieldCount > 0`, returns `{ success: false, undecryptableFields, error: 'Refusing re-encryption: ...' }` without touching any field, guaranteeing ciphertext is never double-encrypted or destroyed.
     - Only if `100%` of encrypted envelopes decrypt cleanly does it re-encrypt to shared **`e3:`** using `_masterKey`.
2. **Post-Migration Verification Without Printing Secrets:**
   - Clear `LE_LEGACY_FIELD_ENCRYPTION_KEY` from memory/environment and re-initialize strictly with **`LE_FIELD_ENCRYPTION_KEY` only**.
   - Re-run `inspectRecordDecryptionHealth(migratedRows)` on a clean check: confirm **`undecryptableRows === 0`**, **`undecryptableFieldCount === 0`**, and **`requiresLegacyKeyMigration === false`** (zero `e1:`/`e2:`/`e3:` failures remaining).
   - Test opening migrated sample customer/order screens inside an isolated test/pilot session using strictly the shared `LE_FIELD_ENCRYPTION_KEY` to confirm multi-workstation parity.
