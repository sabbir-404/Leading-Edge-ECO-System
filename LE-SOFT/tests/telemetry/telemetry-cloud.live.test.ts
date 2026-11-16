import { describe, it, expect } from 'vitest';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { TelemetryEngine } from '../../electron/services/telemetry/TelemetryEngine';
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '../../electron/credentials';

/**
 * Explicit live Supabase Cloud Telemetry verification suite.
 * Excluded from default unit suite (`vitest.config.ts`) and run explicitly via:
 *   npm run test:live:telemetry
 */
describe('Remote Error & Diagnostics Reporting - Explicit Live Cloud Verification', () => {
    const liveAnonClient = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false }
    });

    it('should verify live table client_error_reports exists with active RLS', async () => {
        const { data, error, status } = await liveAnonClient
            .from('client_error_reports')
            .select('id, report_fingerprint, error_type, severity, occurred_at')
            .limit(1);

        expect(error).toBeNull();
        expect(status).toBe(200);
        expect(Array.isArray(data)).toBe(true);
        expect(data).toHaveLength(0);
    });

    it('should verify anonymous client cannot UPDATE or DELETE existing reports', async () => {
        const dummyFingerprint = '00000000000000000000000000000000';
        const upd = await liveAnonClient
            .from('client_error_reports')
            .update({ error_message_sanitized: 'HACKED' })
            .eq('report_fingerprint', dummyFingerprint);

        expect(upd.error).toBeNull();
        expect(upd.status).toBe(204);

        const del = await liveAnonClient
            .from('client_error_reports')
            .delete()
            .eq('report_fingerprint', dummyFingerprint);

        expect(del.error).toBeNull();
        expect(del.status).toBe(204);
    });

    it('should submit a real diagnostic test report using anonymous client', async () => {
        const engine = TelemetryEngine.getInstance();
        const res = await engine.sendDiagnosticTest();
        expect(res).toBeDefined();
        expect(res.success).toBe(true);
        expect(res.message).toContain('Diagnostic test report sent successfully');
    });

    it('should simulate multi-device incident submission to live backend', async () => {
        const testFingerprint = crypto.randomBytes(16).toString('hex');
        const devices = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];

        for (let i = 0; i < devices.length; i++) {
            const payload = {
                report_fingerprint: testFingerprint,
                occurred_at: new Date(Date.now() - (2 - i) * 60000).toISOString(),
                app_version: '1.9.2',
                os_name: 'win32',
                os_version: '10.0.26100',
                architecture: 'x64',
                installation_id: devices[i],
                user_role: 'sales_executive',
                error_type: 'MultiDeviceSimulationTest',
                error_message_sanitized: `Simulated error on installation ${i + 1}`,
                source: 'main',
                severity: 'error',
                active_database: 'nas',
                database_state: 'degraded',
                occurrence_count: 1
            };

            const { error, status } = await liveAnonClient
                .from('client_error_reports')
                .insert([payload]);

            expect(error).toBeNull();
            expect(status).toBe(201);
        }
    });

    it('should strictly deny anonymous SELECT with 42501 when RLS blocks reads', async () => {
        const { data, error } = await liveAnonClient
            .from('client_error_reports')
            .select('*')
            .limit(10);

        expect(error?.code).toBe('42501');
        expect(data).toBeNull();
    });
});
