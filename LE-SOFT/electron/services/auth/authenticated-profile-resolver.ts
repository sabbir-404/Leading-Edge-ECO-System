const SAFE_USER_PROFILE_FIELDS =
    'id,username,full_name,role,email,phone,is_active,group_id,auth_id,user_groups(permissions,is_active)';

export interface AuthenticatedProfileResult {
    profile: any | null;
    error: any | null;
}

/**
 * Resolve an application profile only after Supabase Auth has issued a user
 * session. The cloud users table is the identity authority; the NAS directory
 * intentionally does not expose auth_id or password_hash to desktop clients.
 */
export async function resolveAuthenticatedProfile(
    client: any,
    authUserId: string,
    username: string,
    email: string,
): Promise<AuthenticatedProfileResult> {
    try {
        const byAuth = await client.from('users')
            .select(SAFE_USER_PROFILE_FIELDS)
            .eq('auth_id', authUserId)
            .maybeSingle();
        if (byAuth.error) return { profile: null, error: byAuth.error };
        if (byAuth.data) return { profile: byAuth.data, error: null };

        // Legacy cloud profiles may predate auth_id linking. Resolve only by
        // exact identity fields after successful Auth, and never by metadata.
        const candidates = [
            ...(username && !username.includes('@') ? [{ field: 'username', value: username }] : []),
            ...(email ? [{ field: 'email', value: email }] : []),
        ];
        for (const candidate of candidates) {
            const result = await client.from('users')
                .select(SAFE_USER_PROFILE_FIELDS)
                .eq(candidate.field, candidate.value)
                .maybeSingle();
            if (result.error) return { profile: null, error: result.error };
            if (!result.data) continue;
            if (result.data.auth_id && result.data.auth_id !== authUserId) {
                return {
                    profile: null,
                    error: new Error('The user profile is linked to a different authentication account.'),
                };
            }
            return { profile: result.data, error: null };
        }
        return { profile: null, error: null };
    } catch (error) {
        return { profile: null, error };
    }
}
