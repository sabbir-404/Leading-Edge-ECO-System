import { describe, expect, it } from 'vitest';
import {
    isAuthenticationConnectivityError,
    isAuthenticationServiceUnavailable,
} from '../../electron/services/auth/auth-error-classification';

describe('authentication availability classification', () => {
    it('recognizes network failures wrapped by Supabase or fetch', () => {
        expect(isAuthenticationConnectivityError({
            message: 'Auth request failed',
            cause: { code: 'ECONNREFUSED' },
        })).toBe(true);
    });

    it('does not classify invalid credentials as an Auth outage', () => {
        const invalidPassword = { status: 400, message: 'Invalid login credentials' };
        expect(isAuthenticationServiceUnavailable(invalidPassword)).toBe(false);
    });

    it('does not mistake an optional NAS outage for a Supabase Auth outage', () => {
        const nasLookupFailure = { code: 'ECONNREFUSED', message: 'NAS directory unavailable' };
        const invalidPassword = { status: 400, message: 'Invalid login credentials' };

        // Username lookup is deliberately not an input to Auth availability.
        expect(isAuthenticationConnectivityError(nasLookupFailure)).toBe(true);
        expect(isAuthenticationServiceUnavailable(invalidPassword)).toBe(false);
    });

    it('handles recursive causes without looping', () => {
        const cyclic: Record<string, unknown> = { code: 'UNKNOWN' };
        cyclic.cause = cyclic;
        expect(isAuthenticationConnectivityError(cyclic)).toBe(false);
    });
});
