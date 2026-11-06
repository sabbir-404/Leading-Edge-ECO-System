import { describe, expect, it, vi } from 'vitest';
import { resolveAuthenticatedProfile } from '../../electron/services/auth/authenticated-profile-resolver';

function mockClient(responses: Array<{ data: unknown; error: unknown }>) {
    const calls: Array<{ table: string; fields: string; field: string; value: string }> = [];
    const client = {
        from: vi.fn((table: string) => {
            const call: any = { table, fields: '', field: '', value: '' };
            calls.push(call);
            call.select = vi.fn((fields: string) => { call.fields = fields; return call; });
            call.eq = vi.fn((field: string, value: string) => { call.field = field; call.value = value; return call; });
            call.maybeSingle = vi.fn(async () => responses.shift() || { data: null, error: null });
            return call;
        }),
    };
    return { client, calls };
}

describe('authenticated application profile resolution', () => {
    it('uses the authenticated cloud profile by auth id with a safe field projection', async () => {
        const profile = { id: 72, username: 'staff', auth_id: 'auth-1', user_groups: { permissions: {} } };
        const { client, calls } = mockClient([{ data: profile, error: null }]);

        await expect(resolveAuthenticatedProfile(client, 'auth-1', 'staff', 'staff@lesoft.local'))
            .resolves.toEqual({ profile, error: null });
        expect(calls[0]).toMatchObject({ table: 'users', field: 'auth_id', value: 'auth-1' });
        expect(calls[0].fields).not.toContain('password_hash');
    });

    it('resolves a legacy profile by exact username after Auth, without querying NAS', async () => {
        const profile = { id: 73, username: 'akib', auth_id: null };
        const { client, calls } = mockClient([
            { data: null, error: null },
            { data: profile, error: null },
        ]);

        await expect(resolveAuthenticatedProfile(client, 'auth-2', 'akib', 'akib@lesoft.local'))
            .resolves.toEqual({ profile, error: null });
        expect(calls.map(({ field }) => field)).toEqual(['auth_id', 'username']);
    });

    it('rejects an exact-name profile linked to another Auth identity', async () => {
        const { client } = mockClient([
            { data: null, error: null },
            { data: { id: 74, username: 'staff', auth_id: 'other-auth' }, error: null },
        ]);

        const result = await resolveAuthenticatedProfile(client, 'auth-3', 'staff', 'staff@lesoft.local');
        expect(result.profile).toBeNull();
        expect(result.error).toBeInstanceOf(Error);
    });
});
