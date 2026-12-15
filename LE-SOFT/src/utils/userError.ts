import { isSuperadmin } from './permissions';

export const FRIENDLY_LOGIN_ERROR =
    'Unable to sign in right now. Please try again later or contact your administrator.';

export const FRIENDLY_GENERIC_ERROR =
    'Service temporarily unavailable. Please try again later or contact your administrator.';

const TECHNICAL_UI_PATTERNS: RegExp[] = [
    /\btruenas\b/i,
    /\bpostgrest\b/i,
    /\bpostgresql\b/i,
    /\bpostgres\b/i,
    /\bsupabase\b/i,
    /\bcloudflare\b/i,
    /\bcf[-_ ]access\b/i,
    /\btailscale\b/i,
    /\bsqlite\b/i,
    /\boutbox\b/i,
    /\bfailover\b/i,
    /\bpgrst\d+\b/i,
    /\b(?:42P\d{2}|42\d{3}|235\d{2}|22P\d{2}|08\d{3})\b/i,
    /\b(?:econnrefused|econnreset|etimedout|enotfound|ehostunreach|eai_again)\b/i,
    /\b(?:fetch failed|failed to fetch|network request failed|socket hang up|connection refused)\b/i,
    /\b(?:nas[-_ ]?jwt|nas_authenticated|web_anon|erp_authenticate_operator|erp_validate_operator_session)\b/i,
    /\bdb\.lenas\.me\b/i,
    /\bstorage\.lenas\.me\b/i,
    /https?:\/\/[^\s"'<>]+/i,
    /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/,
    /\b(?:relation|column|schema|migration|rpc)\s+["'`]?[a-z0-9_.]+["'`]?/i,
    /\b(?:jwt|signing key|private key|error invoking remote method)\b/i,
];

export function stripElectronIpcWrapper(message: string): string {
    return message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '').trim();
}

export function sanitizeUiError(
    error: unknown,
    fallback = FRIENDLY_GENERIC_ERROR,
    allowTechnicalForSuperadmin = false,
): string {
    const raw =
        error instanceof Error
            ? error.message
            : typeof error === 'string'
                ? error
                : error && typeof error === 'object' && typeof (error as any).message === 'string'
                    ? (error as any).message
                    : '';

    const clean = stripElectronIpcWrapper(raw);
    if (!clean) return fallback;

    if (allowTechnicalForSuperadmin && isSuperadmin()) {
        return clean;
    }

    if (TECHNICAL_UI_PATTERNS.some((pattern) => pattern.test(clean))) {
        return fallback;
    }

    return clean;
}
