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
    supabaseAdmin: any,
    input: CloudUserProfileSyncInput
): Promise<{ success: boolean; error?: string }> {
    const resolvedUsername = resolveSyncUsername({
        username: input.username,
        fullName: input.fullName,
        email: input.email,
        authId: input.authUserId,
    });
    if (!resolvedUsername) {
        return {
            success: false,
            error: 'Cloud profile sync aborted: a non-empty username is required by public.users.',
        };
    }

    const cloudProfilePayload = {
        auth_id: input.authUserId,
        username: resolvedUsername,
        group_id: input.groupId,
        phone: input.phone || '',
        email: input.email || '',
        role: input.role || 'operator',
        full_name: input.fullName || resolvedUsername,
        password_hash: 'managed_by_supabase_auth',
        is_active: 1,
    };

    const { data: byAuth, error: byAuthErr } = await supabaseAdmin
        .from('users')
        .select('id, auth_id, username')
        .eq('auth_id', input.authUserId)
        .maybeSingle();
    if (byAuthErr) return { success: false, error: byAuthErr.message || 'Failed to lookup cloud user by auth_id' };

    let targetProfile = byAuth;

    if (!targetProfile) {
        const { data: byUsername, error: byUserErr } = await supabaseAdmin
            .from('users')
            .select('id, auth_id, username')
            .eq('username', resolvedUsername)
            .maybeSingle();
        if (byUserErr) return { success: false, error: byUserErr.message || 'Failed to lookup cloud user by username' };
        if (byUsername) {
            if (byUsername.auth_id && byUsername.auth_id !== input.authUserId) {
                return {
                    success: false,
                    error: `Cloud profile conflict: username "${resolvedUsername}" is already linked to another auth account.`,
                };
            }
            targetProfile = byUsername;
        }
    }

    if (!targetProfile && input.email) {
        const { data: byEmail, error: byEmailErr } = await supabaseAdmin
            .from('users')
            .select('id, auth_id, username')
            .ilike('email', input.email)
            .maybeSingle();
        if (byEmailErr) return { success: false, error: byEmailErr.message || 'Failed to lookup cloud user by email' };
        if (byEmail) {
            if (byEmail.auth_id && byEmail.auth_id !== input.authUserId) {
                return {
                    success: false,
                    error: `Cloud profile conflict: email "${input.email}" is already linked to another auth account.`,
                };
            }
            targetProfile = byEmail;
        }
    }

    const writeRes = targetProfile
        ? await supabaseAdmin.from('users').update(cloudProfilePayload).eq('id', targetProfile.id)
        : await supabaseAdmin.from('users').insert(cloudProfilePayload);

    if (writeRes.error) {
        return { success: false, error: writeRes.error.message || 'Cloud profile write failed' };
    }

    return { success: true };
}
