import type { UserSession } from '../session-manager';

export const FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE =
    'Unable to sign in right now. Please try again later or contact your administrator.';

export const FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE =
    'Service temporarily unavailable. Please try again later or contact your administrator.';

const TECHNICAL_ERROR_PATTERNS: RegExp[] = [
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
    /\bdead[-_ ]letter\b/i,
    /\bpgrst\d+\b/i,
    /\b(?:42P\d{2}|42\d{3}|235\d{2}|22P\d{2}|08\d{3})\b/i,
    /\b(?:econnrefused|econnreset|etimedout|enotfound|ehostunreach|eai_again|und_err_connect_timeout)\b/i,
    /\b(?:fetch failed|failed to fetch|network request failed|socket hang up|connection refused)\b/i,
    /\b(?:nas[-_ ]?jwt|nas_authenticated|web_anon|erp_authenticate_operator|erp_validate_operator_session)\b/i,
    /\bdb\.lenas\.me\b/i,
    /\bstorage\.lenas\.me\b/i,
    /\b(?:100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|127\.0\.0\.1)(?::\d+)?\b/,
    /https?:\/\/[^\s"'<>]+/i,
    /\b(?:relation|column|schema|migration|rpc)\s+["'`]?[a-z0-9_.]+["'`]?/i,
    /\b(?:does not exist|schema cache|pgrst)\b/i,
    /\b(?:jwt|signing key|private key)\b/i,
    /\bat\s+[A-Za-z0-9_$.]+\s+\([^)]+:\d+:\d+\)/,
];

export function isSuperadminSession(session?: Pick<UserSession, 'role'> | null): boolean {
    return String(session?.role || '').trim().toLowerCase() === 'superadmin';
}

export function isTechnicalErrorText(message: unknown): boolean {
    if (typeof message !== 'string') return false;
    const trimmed = message.trim();
    if (!trimmed) return false;
    return TECHNICAL_ERROR_PATTERNS.some((pattern) => pattern.test(trimmed));
}

/**
 * Redacts credentials, tokens, signing keys, and private network endpoints from
 * diagnostic strings shown inside superadmin-only monitoring views.
 */
export function sanitizeDiagnosticText(input: unknown): string {
    if (typeof input !== 'string') return '';
    let out = input;

    out = out.replace(/eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?/g, '[REDACTED_JWT]');
    out = out.replace(/Bearer\s+[A-Za-z0-9._\-~+/=]+/gi, 'Bearer [REDACTED]');
    out = out.replace(/-----BEGIN[ A-Z0-9_-]+KEY-----[\s\S]*?-----END[ A-Z0-9_-]+KEY-----/g, '[REDACTED_KEY]');
    out = out.replace(
        /(["']?(?:password|passwd|pwd|secret|token|apikey|api_key|service_?role_?key|cf_?access_?client_?secret|field_?encryption_?key|jwt_?secret|pgrst_jwt_secret)["']?\s*[:=]\s*["']?)([^"',\s}{&]+)(["']?)/gi,
        '$1[REDACTED]$3',
    );
    out = out.replace(/(postgres(?:ql)?:\/\/[^:]+:)[^@]+(@)/gi, '$1[REDACTED]$2');
    out = out.replace(
        /https?:\/\/(?:localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?::\d+)?(?:\/[^\s"'<>]*)?/gi,
        '[PRIVATE_ENDPOINT]',
    );
    out = out.replace(
        /\b(?:localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})(?::\d+)\b/gi,
        '[PRIVATE_ENDPOINT]',
    );

    return out;
}

function extractRawErrorText(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object') {
        const rec = error as Record<string, any>;
        const parts = [rec.message, rec.details, rec.hint].filter((v) => typeof v === 'string' && v.trim());
        if (parts.length > 0) return parts.join(' ');
    }
    return String(error || '');
}

export function sanitizeUserFacingErrorMessage(
    error: unknown,
    isSuperadmin: boolean,
    fallback = FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE,
): string {
    const normalized = extractRawErrorText(error).trim();
    if (!normalized) return fallback;

    if (isSuperadmin) {
        return sanitizeDiagnosticText(normalized) || fallback;
    }

    if (isTechnicalErrorText(normalized)) {
        return fallback;
    }

    return normalized;
}

export function wrapIpcListenerForVisibility<TArgs extends any[], TResult>(
    channel: string,
    listener: (...args: TArgs) => Promise<TResult> | TResult,
    getSession: () => Pick<UserSession, 'role'> | null,
): (...args: TArgs) => Promise<TResult> {
    const isAuthChannel = channel === 'authenticate-user';
    const friendlyFallback = isAuthChannel
        ? FRIENDLY_LOGIN_UNAVAILABLE_MESSAGE
        : FRIENDLY_SERVICE_UNAVAILABLE_MESSAGE;

    return async (...args: TArgs): Promise<TResult> => {
        try {
            const result = await listener(...args);
            const superadmin = isSuperadminSession(getSession());
            if (!superadmin && result && typeof result === 'object' && !Array.isArray(result)) {
                const record = result as Record<string, any>;
                if (typeof record.error === 'string' && isTechnicalErrorText(record.error)) {
                    console.warn(`[VisibilityPolicy] Sanitized technical IPC error field on "${channel}":`, sanitizeDiagnosticText(record.error));
                    return {
                        ...record,
                        error: friendlyFallback,
                    } as unknown as TResult;
                }
            }
            return result;
        } catch (err: any) {
            const superadmin = isSuperadminSession(getSession());
            const rawMsg = extractRawErrorText(err);
            if (!superadmin && isTechnicalErrorText(rawMsg)) {
                console.warn(`[VisibilityPolicy] Redacted technical exception on "${channel}":`, sanitizeDiagnosticText(rawMsg));
                throw new Error(friendlyFallback);
            }
            throw err;
        }
    };
}
