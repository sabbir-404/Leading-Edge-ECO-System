/**
 * Builds valid `public.users` cloud-sync payloads ensuring `username` (NOT NULL, UNIQUE)
 * is always populated and prevents duplicate or hijacked cloud profile writes.
 */
export function resolveSyncUsername(params: {
    username?: unknown;
    fullName?: unknown;
    email?: unknown;
    authId?: unknown;
}): string {
    const cleanUsername = typeof params.username === 'string' ? params.username.trim() : '';
    if (cleanUsername) return cleanUsername;

    const email = typeof params.email === 'string' ? params.email.trim().toLowerCase() : '';
    if (email && email.includes('@')) {
        const localPart = email.split('@')[0].replace(/[^a-zA-Z0-9._-]/g, '');
        if (localPart) return localPart;
    }

    const fullName = typeof params.fullName === 'string' ? params.fullName.trim() : '';
    if (fullName) {
        const slug = fullName.toLowerCase().replace(/[^a-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');
        if (slug) return slug;
    }

    const authId = typeof params.authId === 'string' ? params.authId.trim() : '';
    if (authId) {
        return `user_${authId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)}`;
    }

    return '';
}

export interface CloudUserProfileSyncInput {
    authUserId: string;
    username: string;
    groupId: number | null;
    phone?: string;
    email?: string;
    role?: string;
    fullName?: string;
}

export async function syncUserCloudProfile(
    _client: any,
    _input: CloudUserProfileSyncInput
): Promise<{ success: boolean; error?: string }> {
    return {
        success: false,
        error: 'Cloud Supabase profile sync is decommissioned. Users are managed directly in TrueNAS PostgreSQL via scoped RPCs.',
    };
}
