/**
 * scripts/mint-workstation-nas-jwt.cjs
 *
 * Controlled Operator Workstation `nas_authenticated` HS256 JWT Minter.
 *
 * Security Invariants:
 *  1. Signing secrets are NEVER accepted via CLI argv (`--secret` is rejected) and NEVER written to logs/stdout.
 *     Supply the secret solely via stdin (`--secret-stdin`) or a chmod 0600 file (`--secret-file`).
 *  2. Enforces minimum 32-byte signing key and supports raw UTF-8, Base64 (`--secret-encoding base64`),
 *     or PostgREST symmetric JWK JSON (`kty: "oct"`).
 *  3. Enforces scoped claims:
 *       role: 'nas_authenticated'
 *       sub:  workstation ID (e.g. 'ws-showroom-01')
 *       jti:  unique UUID v4 for revocation/inventory tracking
 *       iss:  'lesoft-nas-auth'
 *       aud:  'lesoft-postgrest-storage'
 *       exp:  strict 1..90 day expiry policy (default 30 days)
 *  4. Explicitly distinguishes and rejects Migration 008 64-hex opaque operator session tokens
 *     so internal DB session tokens are never mistaken for PostgREST Bearer JWTs.
 *  5. Never prints raw JWT or signing secret to stdout unless `--stdout-token-for-pipe` is intentionally
 *     requested for piping directly to another process; default writes sealed 0600 envelope via `--out-sealed-file`.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_PILOT_TTL_DAYS = 90;
const DEFAULT_TTL_DAYS = 30;
const OPERATOR_SESSION_HEX_RE = /^[0-9a-f]{64}$/i;
const WORKSTATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,63}$/;

function isOpaqueOperatorSessionToken(value) {
    return OPERATOR_SESSION_HEX_RE.test(String(value || '').trim());
}

function decodeSigningKeyBytes(rawInput, encoding = 'auto') {
    const trimmed = String(rawInput || '').replace(/[\r\n]+$/, '');
    if (!trimmed) {
        throw new Error('Signing secret input is empty.');
    }

    if (encoding === 'jwk' || (encoding === 'auto' && trimmed.trim().startsWith('{'))) {
        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            throw new Error('Signing secret looks like JSON but failed JWK parsing.');
        }
        const keyObj = Array.isArray(parsed?.keys) ? parsed.keys[0] : parsed;
        if (!keyObj || keyObj.kty !== 'oct' || typeof keyObj.k !== 'string') {
            throw new Error('JWK must contain a symmetric kty="oct" key.');
        }
        const keyBytes = Buffer.from(keyObj.k, 'base64url');
        if (keyBytes.length < 32) {
            throw new Error(`Decoded JWK signing key is too short (${keyBytes.length} bytes; minimum 32).`);
        }
        return keyBytes;
    }

    if (encoding === 'base64' || (encoding === 'auto' && trimmed.startsWith('base64:'))) {
        const b64 = trimmed.startsWith('base64:') ? trimmed.slice('base64:'.length) : trimmed;
        const keyBytes = Buffer.from(b64.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
        if (keyBytes.length < 32) {
            throw new Error(`Decoded Base64 signing key is too short (${keyBytes.length} bytes; minimum 32).`);
        }
        return keyBytes;
    }

    const utf8Bytes = Buffer.from(trimmed, 'utf8');
    if (utf8Bytes.length < 32) {
        throw new Error(`Signing key must be at least 32 bytes (got ${utf8Bytes.length}).`);
    }
    return utf8Bytes;
}

function mintWorkstationNasJwt({
    secretInput,
    secretEncoding = 'auto',
    workstationId,
    ttlDays = DEFAULT_TTL_DAYS,
    nowUnixSec = Math.floor(Date.now() / 1000),
    compatVerified = false,
}) {
    if (!compatVerified) {
        throw new Error('Refusing to mint JWT before live signing-key compatibility is confirmed (--compat-verified).');
    }
    const cleanWs = String(workstationId || '').trim();
    if (!WORKSTATION_ID_RE.test(cleanWs)) {
        throw new Error('Invalid workstationId: must be 3..64 chars of [a-zA-Z0-9._-].');
    }
    const days = Number(ttlDays);
    if (!Number.isInteger(days) || days < 1 || days > MAX_PILOT_TTL_DAYS) {
        throw new Error(`ttlDays must be an integer between 1 and ${MAX_PILOT_TTL_DAYS} days.`);
    }

    const keyBytes = decodeSigningKeyBytes(secretInput, secretEncoding);
    const jti = crypto.randomUUID();
    const iat = nowUnixSec;
    const nbf = nowUnixSec - 30;
    const exp = nowUnixSec + days * 86400;

    const header = { alg: 'HS256', typ: 'JWT' };
    const claims = {
        role: 'nas_authenticated',
        sub: cleanWs,
        jti,
        iss: 'lesoft-nas-auth',
        aud: 'lesoft-postgrest-storage',
        iat,
        nbf,
        exp,
    };

    const hSeg = Buffer.from(JSON.stringify(header)).toString('base64url');
    const pSeg = Buffer.from(JSON.stringify(claims)).toString('base64url');
    const sigSeg = crypto.createHmac('sha256', keyBytes).update(`${hSeg}.${pSeg}`).digest('base64url');
    const token = `${hSeg}.${pSeg}.${sigSeg}`;
    const tokenSha256Prefix = crypto.createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 16);

    return {
        token,
        metadata: {
            role: 'nas_authenticated',
            sub: cleanWs,
            jti,
            iss: claims.iss,
            aud: claims.aud,
            iatIso: new Date(iat * 1000).toISOString(),
            expiresAtIso: new Date(exp * 1000).toISOString(),
            ttlDays: days,
            tokenSha256Prefix,
        },
    };
}

function assertValidPostgrestJwtNotOperatorToken(candidate) {
    const trimmed = String(candidate || '').trim();
    if (isOpaqueOperatorSessionToken(trimmed)) {
        throw new Error(
            'Refused Migration 008 64-hex opaque operator session token where a PostgREST HS256 JWT is required. '
            + 'Operator session tokens authenticate p_session_token inside PostgREST RPCs and are NOT interchangeable with Bearer HS256 JWTs.'
        );
    }
    const parts = trimmed.split('.');
    if (parts.length !== 3 || parts.some((p) => !p)) {
        throw new Error('Expected a 3-part HS256 JWT (header.payload.signature).');
    }
    return trimmed;
}

function parseCliArgs(argv) {
    const opts = {
        workstationId: '',
        ttlDays: DEFAULT_TTL_DAYS,
        secretStdin: false,
        secretFile: '',
        secretEncoding: 'auto',
        compatVerified: false,
        outSealedFile: '',
        stdoutTokenForPipe: false,
    };
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--secret' || arg.startsWith('--secret=')) {
            throw new Error('Refusing --secret on CLI argv to prevent credential leakage in process listings; use --secret-stdin or --secret-file.');
        }
        if (arg === '--workstation-id') opts.workstationId = argv[++i] || '';
        else if (arg === '--ttl-days') opts.ttlDays = Number(argv[++i]);
        else if (arg === '--secret-stdin') opts.secretStdin = true;
        else if (arg === '--secret-file') opts.secretFile = argv[++i] || '';
        else if (arg === '--secret-encoding') opts.secretEncoding = argv[++i] || 'auto';
        else if (arg === '--compat-verified') opts.compatVerified = true;
        else if (arg === '--out-sealed-file') opts.outSealedFile = argv[++i] || '';
        else if (arg === '--stdout-token-for-pipe') opts.stdoutTokenForPipe = true;
        else throw new Error(`Unknown option: ${arg}`);
    }
    return opts;
}

function assertNotSymlinkIfExists(filePath, label) {
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
        throw new Error(`Refusing symlink for ${label}: ${filePath}`);
    }
}

function main() {
    const opts = parseCliArgs(process.argv.slice(2));
    if (!opts.secretStdin && !opts.secretFile) {
        throw new Error('Must provide either --secret-stdin or --secret-file <path>.');
    }
    if (!opts.outSealedFile && !opts.stdoutTokenForPipe) {
        throw new Error('Specify --out-sealed-file <path> (recommended) or --stdout-token-for-pipe.');
    }

    let secretInput;
    if (opts.secretStdin) {
        secretInput = fs.readFileSync(0, 'utf8');
    } else {
        const resolvedSecretPath = path.resolve(opts.secretFile);
        assertNotSymlinkIfExists(resolvedSecretPath, '--secret-file');
        secretInput = fs.readFileSync(resolvedSecretPath, 'utf8');
    }

    const { token, metadata } = mintWorkstationNasJwt({
        secretInput,
        secretEncoding: opts.secretEncoding,
        workstationId: opts.workstationId,
        ttlDays: opts.ttlDays,
        compatVerified: opts.compatVerified,
    });

    if (opts.outSealedFile) {
        const outPath = path.resolve(opts.outSealedFile);
        assertNotSymlinkIfExists(outPath, '--out-sealed-file');
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(
            outPath,
            JSON.stringify({
                schemaVersion: 1,
                workstationId: metadata.sub,
                jti: metadata.jti,
                expiresAtIso: metadata.expiresAtIso,
                nasJwtToken: token,
            }, null, 2),
            { encoding: 'utf8', mode: 0o600 }
        );
        try { fs.chmodSync(outPath, 0o600); } catch {}
        process.stdout.write(`${JSON.stringify({ ok: true, sealedFile: outPath, metadata })}\n`);
        return;
    }

    process.stdout.write(`${token}\n`);
}

if (require.main === module) {
    try {
        main();
    } catch (err) {
        console.error(err?.message || String(err));
        process.exit(1);
    }
}

module.exports = {
    DEFAULT_TTL_DAYS,
    MAX_PILOT_TTL_DAYS,
    assertValidPostgrestJwtNotOperatorToken,
    decodeSigningKeyBytes,
    isOpaqueOperatorSessionToken,
    mintWorkstationNasJwt,
};
