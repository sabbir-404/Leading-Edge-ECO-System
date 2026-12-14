/**
 * Strict allowlist helpers for Cloudflare Access tunnel endpoints.
 * Ensures CF-Access-Client-Id and CF-Access-Client-Secret are attached ONLY
 * to exact approved HTTPS tunnel hostnames on standard port 443 with no userinfo.
 */

export const APPROVED_CLOUDFLARE_STORAGE_HOSTS = ['storage.lenas.me'] as const;
export const APPROVED_CLOUDFLARE_DB_HOSTS = ['db.lenas.me'] as const;
export const APPROVED_CLOUDFLARE_ENROLLMENT_HOSTS = ['auth.lenas.me'] as const;
export const APPROVED_CLOUDFLARE_HOSTS = ['storage.lenas.me', 'db.lenas.me'] as const;

export type CloudflareTunnelKind = 'storage' | 'db' | 'enrollment' | 'any';

function resolveAllowedHosts(kindOrHosts?: CloudflareTunnelKind | readonly string[]): readonly string[] {
    if (Array.isArray(kindOrHosts)) {
        return kindOrHosts;
    }
    if (kindOrHosts === 'db') return APPROVED_CLOUDFLARE_DB_HOSTS;
    if (kindOrHosts === 'enrollment') return APPROVED_CLOUDFLARE_ENROLLMENT_HOSTS;
    if (kindOrHosts === 'any') return APPROVED_CLOUDFLARE_HOSTS;
    return APPROVED_CLOUDFLARE_STORAGE_HOSTS;
}

/**
 * Strictly validates that `urlStr` targets an approved Cloudflare tunnel endpoint:
 * - Scheme is strictly `https:`
 * - No userinfo (`username` or `password` / `@` authority confusion)
 * - Exact lowercase hostname match (rejects lookalikes, subdomains, suffixes, and IPs)
 * - Port is implicit default or explicit `443`
 */
export function isApprovedCloudflareTunnelUrl(
    urlStr: string,
    kindOrHosts: CloudflareTunnelKind | readonly string[] = APPROVED_CLOUDFLARE_STORAGE_HOSTS
): boolean {
    if (!urlStr || typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed || trimmed !== urlStr) return false;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol.toLowerCase() !== 'https:') return false;
        if (parsed.username || parsed.password) return false;
        const effectivePort = parsed.port || '443';
        if (effectivePort !== '443') return false;
        const host = parsed.hostname.toLowerCase();
        const allowed = resolveAllowedHosts(kindOrHosts);
        return allowed.some((h) => h.toLowerCase() === host);
    } catch {
        return false;
    }
}

export function isApprovedCloudflareDbTunnelUrl(urlStr: string): boolean {
    return isApprovedCloudflareTunnelUrl(urlStr, APPROVED_CLOUDFLARE_DB_HOSTS);
}

export function isApprovedCloudflareHostUrl(urlStr: string): boolean {
    return isApprovedCloudflareTunnelUrl(urlStr, APPROVED_CLOUDFLARE_HOSTS);
}

/**
 * Filters Cloudflare Access headers so credentials are emitted ONLY for an
 * approved tunnel URL matching the expected service kind.
 */
export function filterCfAccessHeadersForUrl(
    urlStr: string | null | undefined,
    cfHeaders: Record<string, string> | null | undefined,
    kindOrHosts: CloudflareTunnelKind | readonly string[] = APPROVED_CLOUDFLARE_STORAGE_HOSTS
): Record<string, string> {
    if (!urlStr || !cfHeaders || !isApprovedCloudflareTunnelUrl(urlStr, kindOrHosts)) {
        return {};
    }
    const filtered: Record<string, string> = {};
    if (cfHeaders['CF-Access-Client-Id']) {
        filtered['CF-Access-Client-Id'] = cfHeaders['CF-Access-Client-Id'];
    }
    if (cfHeaders['CF-Access-Client-Secret']) {
        filtered['CF-Access-Client-Secret'] = cfHeaders['CF-Access-Client-Secret'];
    }
    return filtered;
}
