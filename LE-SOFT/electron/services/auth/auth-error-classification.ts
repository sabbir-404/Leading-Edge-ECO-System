/** True when an error indicates a request could not reach its remote service. */
export function isAuthenticationConnectivityError(error: any, visited = new Set<any>()): boolean {
    // This helper is recursive; guard against callbacks such as Array.some
    // supplying their numeric index as the second argument.
    if (!(visited instanceof Set)) visited = new Set<any>();
    if (!error || visited.has(error)) return false;
    if (typeof error === 'string') {
        return /ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|fetch failed|failed to fetch|network request failed|socket hang up|connection refused/i.test(error);
    }
    if (typeof error !== 'object') return false;
    visited.add(error);
    const networkCodes = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
    if (networkCodes.has(String(error.code || '').toUpperCase())) return true;
    if (isAuthenticationConnectivityError(error.message, visited)) return true;
    return isAuthenticationConnectivityError(error.cause, visited)
        || isAuthenticationConnectivityError(error.originalError, visited)
        || isAuthenticationConnectivityError(error.context, visited);
}

/**
 * Only an Auth request failure can mean that authentication is unavailable.
 * Username resolution is an optional database lookup and may use NAS; an NAS
 * outage must not hide Supabase Auth's real result or trigger offline login.
 */
export function isAuthenticationServiceUnavailable(authError: unknown): boolean {
    return isAuthenticationConnectivityError(authError);
}
