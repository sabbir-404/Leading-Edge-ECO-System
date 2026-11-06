/** Resolve a staff username to its Auth email using only the privileged NAS client. */
export async function resolveUsernameEmail(
    username: string,
    nasClient: any,
    nasAvailable: boolean,
): Promise<{ email: string; error: any | null }> {
    const fallbackEmail = username.includes('@') ? username : `${username}@lesoft.local`;
    if (username.includes('@') || !nasAvailable || !nasClient) {
        return { email: fallbackEmail, error: null };
    }

    try {
        const { data, error } = await nasClient
            .from('users')
            .select('email')
            .ilike('username', username)
            .eq('is_active', 1)
            .maybeSingle();

        if (error) return { email: fallbackEmail, error };
        return {
            email: typeof data?.email === 'string' && data.email.includes('@')
                ? data.email.trim()
                : fallbackEmail,
            error: null,
        };
    } catch (error) {
        return { email: fallbackEmail, error };
    }
}
