import { describe, expect, it, vi } from 'vitest';
import { resolveUsernameEmail } from '../../electron/services/auth/username-email-resolver';

function mockNasLookup(result: { data: unknown; error: unknown }) {
    const query: any = {};
    query.from = vi.fn(() => query);
    query.select = vi.fn(() => query);
    query.ilike = vi.fn(() => query);
    query.eq = vi.fn(() => query);
    query.maybeSingle = vi.fn(async () => result);
    return query;
}

describe('username email resolution for desktop authentication', () => {
    it('resolves a username through the authorized NAS client', async () => {
        const nas = mockNasLookup({ data: { email: 'staff@example.com' }, error: null });

        await expect(resolveUsernameEmail('staff', nas, true)).resolves.toEqual({
            email: 'staff@example.com',
            error: null,
        });
        expect(nas.from).toHaveBeenCalledWith('users');
        expect(nas.maybeSingle).toHaveBeenCalledOnce();
    });

    it('does not query any private user table when NAS is unavailable', async () => {
        const nas = mockNasLookup({ data: null, error: null });

        await expect(resolveUsernameEmail('staff', nas, false)).resolves.toEqual({
            email: 'staff@lesoft.local',
            error: null,
        });
        expect(nas.from).not.toHaveBeenCalled();
    });

    it('keeps an authorization failure separate from credential validation', async () => {
        const denied = { code: '42501', status: 401, message: 'permission denied' };
        const nas = mockNasLookup({ data: null, error: denied });

        await expect(resolveUsernameEmail('staff', nas, true)).resolves.toEqual({
            email: 'staff@lesoft.local',
            error: denied,
        });
    });

    it('does not resolve an explicitly supplied email through the database', async () => {
        const nas = mockNasLookup({ data: null, error: null });

        await expect(resolveUsernameEmail('staff@example.com', nas, true)).resolves.toEqual({
            email: 'staff@example.com',
            error: null,
        });
        expect(nas.from).not.toHaveBeenCalled();
    });
});
