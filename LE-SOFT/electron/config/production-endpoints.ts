/**
 * Authoritative built-in non-secret production TrueNAS endpoint manifest.
 *
 * Security invariants:
 *  - Contains ONLY public/private network endpoint URLs (ZERO JWTs, ZERO passwords,
 *    ZERO Cloudflare Service Auth secrets, ZERO signing keys).
 *  - Strictly gated by runtime-environment.ts so development, testing, and staging
 *    runtimes NEVER contact production TrueNAS endpoints.
 */
import { isAllowedNonProductionEndpoint, isNonProductionEnvironment } from '../runtime-environment';
import { isApprovedCloudflareTunnelUrl } from '../utils/cloudflareTunnel';

export const PRODUCTION_TRUENAS_ENDPOINTS = Object.freeze({
    dbTunnelUrl: 'https://db.lenas.me',
    storageTunnelUrl: 'https://storage.lenas.me',
    enrollmentTunnelUrl: 'https://auth.lenas.me',
    dbDirectUrl: 'http://100.88.85.6:3001',
    dbLocalUrl: 'http://192.168.1.14:3001',
    storageDirectUrl: 'http://100.88.85.6:8081',
    storageLocalUrl: 'http://192.168.1.14:8081',
    enrollmentDirectUrl: 'http://100.88.85.6:8085',
    enrollmentLocalUrl: 'http://192.168.1.14:8085',
});

export interface EnrollmentEndpointConfigLike {
    nasEnrollmentUrl?: string;
    nasUrl?: string;
    nasLocalUrl?: string;
}

/**
 * Resolves prioritized TrueNAS Workstation Enrollment Service base URLs.
 *
 * In non-production runtimes (development/testing/staging), strictly filters
 * to approved loopback/staging overrides (LE_WORKSTATION_ENROLLMENT_URL or
 * derived local :8085) and NEVER returns production TrueNAS hosts.
 */
export function resolveEnrollmentServiceCandidates(config: EnrollmentEndpointConfigLike = {}): string[] {
    const nonProduction = isNonProductionEnvironment();
    const envOverride = (process.env.LE_WORKSTATION_ENROLLMENT_URL || '').trim().replace(/\/+$/, '');
    const candidates: string[] = [];

    if (nonProduction) {
        if (envOverride && isAllowedNonProductionEndpoint(envOverride)) {
            candidates.push(envOverride);
        }
        if (config.nasEnrollmentUrl && isAllowedNonProductionEndpoint(config.nasEnrollmentUrl)) {
            candidates.push(config.nasEnrollmentUrl.replace(/\/+$/, ''));
        }
        return Array.from(new Set(candidates));
    }

    if (envOverride && (isApprovedCloudflareTunnelUrl(envOverride, 'enrollment') || /^https?:\/\/(192\.168\.|10\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|172\.(1[6-9]|2\d|3[0-1])\.)/.test(envOverride))) {
        candidates.push(envOverride);
    }
    if (config.nasEnrollmentUrl && config.nasEnrollmentUrl.trim()) {
        candidates.push(config.nasEnrollmentUrl.trim().replace(/\/+$/, ''));
    }

    // Prioritize direct office LAN -> Tailscale WireGuard -> optional approved enrollment tunnel
    if (config.nasLocalUrl && config.nasLocalUrl.includes(':3001')) {
        candidates.push(config.nasLocalUrl.replace(':3001', ':8085').replace(/\/+$/, ''));
    }
    candidates.push(PRODUCTION_TRUENAS_ENDPOINTS.enrollmentLocalUrl);

    if (config.nasUrl && config.nasUrl.includes(':3001')) {
        candidates.push(config.nasUrl.replace(':3001', ':8085').replace(/\/+$/, ''));
    }
    candidates.push(PRODUCTION_TRUENAS_ENDPOINTS.enrollmentDirectUrl);
    candidates.push(PRODUCTION_TRUENAS_ENDPOINTS.enrollmentTunnelUrl);

    return Array.from(new Set(candidates.filter(Boolean)));
}
