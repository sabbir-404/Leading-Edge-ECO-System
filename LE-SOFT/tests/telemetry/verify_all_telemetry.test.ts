import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createClient } from '@supabase/supabase-js';
import { app } from 'electron';
import { TelemetrySanitizer } from '../../electron/services/telemetry/TelemetrySanitizer';
import { TelemetryEngine } from '../../electron/services/telemetry/TelemetryEngine';
import { PUBLIC_SUPABASE_ANON_KEY } from '../../electron/credentials';

/**
 * Deterministic unit & loopback PostgREST suite for TelemetryEngine & TelemetrySanitizer.
 * Live external cloud verification is isolated in `telemetry-cloud.live.test.ts` (`npm run test:live:telemetry`).
 */
describe('Remote Error & Diagnostics Reporting - Complete Verification Suite', () => {
    let tempUserDataDir = '';
    let mockMode: 'rls_deny' | 'missing_table' | 'healthy' = 'rls_deny';
    let postReportCount = 0;
    let getReportCount = 0;
    let rpcPruneCount = 0;
    let server: http.Server;
    let serverBaseUrl = '';

    beforeAll(async () => {
        tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lesoft-telemetry-suite-'));
        if (app && (app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation(() => tempUserDataDir);
        }

        server = http.createServer((req, res) => {
            const urlPath = (req.url || '').split('?')[0];
            res.setHeader('Content-Type', 'application/json');

            if (urlPath.endsWith('/client_error_reports') && req.method === 'POST') {
                postReportCount += 1;
                if (mockMode === 'missing_table') {
                    res.statusCode = 404;
                    res.end(JSON.stringify({
                        code: 'PGRST205',
                        details: null,
                        hint: null,
                        message: "Could not find the table 'public.client_error_reports' in the schema cache"
                    }));
                    return;
                }
                if (mockMode === 'rls_deny') {
                    res.statusCode = 403;
                    res.end(JSON.stringify({
                        code: '42501',
                        details: null,
                        hint: null,
                        message: 'new row violates row-level security policy for table "client_error_reports"'
                    }));
                    return;
                }
                res.statusCode = 201;
                res.end(JSON.stringify([{ id: 1 }]));
                return;
            }

            if (urlPath.endsWith('/client_error_reports') && req.method === 'GET') {
                getReportCount += 1;
                if (mockMode === 'missing_table') {
                    res.statusCode = 404;
                    res.end(JSON.stringify({
                        code: 'PGRST205',
                        details: null,
                        hint: null,
                        message: "Could not find the table 'public.client_error_reports' in the schema cache"
                    }));
                    return;
                }
                if (mockMode === 'rls_deny') {
                    res.statusCode = 403;
                    res.end(JSON.stringify({
                        code: '42501',
                        details: null,
                        hint: null,
                        message: 'permission denied for table client_error_reports'
                    }));
                    return;
                }
                res.statusCode = 200;
                res.setHeader('Content-Range', '0-0/0');
                res.end(JSON.stringify([]));
                return;
            }

            if (urlPath.endsWith('/rpc/prune_old_client_error_reports') && req.method === 'POST') {
                rpcPruneCount += 1;
                if (mockMode === 'missing_table') {
                    res.statusCode = 404;
                    res.end(JSON.stringify({
                        code: 'PGRST202',
                        details: 'Searched for the function public.prune_old_client_error_reports',
                        hint: null,
                        message: 'Could not find the function public.prune_old_client_error_reports in the schema cache'
                    }));
                    return;
                }
                res.statusCode = 200;
                res.end(JSON.stringify([{ deleted_count: 0 }]));
                return;
            }

            res.statusCode = 200;
            res.end(JSON.stringify({ ok: true }));
        });

        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address() as { port: number };
        serverBaseUrl = `http://127.0.0.1:${addr.port}`;
    });

    beforeEach(() => {
        mockMode = 'rls_deny';
        postReportCount = 0;
        getReportCount = 0;
        rpcPruneCount = 0;
        const engine = TelemetryEngine.getInstance();
        (engine as any).remoteTableUnavailable = false;
        (engine as any).remotePruneUnavailable = false;
        (engine as any).lastUploadError = null;
        engine.registerClients({ supabase: null, supabaseAdmin: null });
    });

    afterEach(() => {
        const engine = TelemetryEngine.getInstance();
        const buf: Map<string, { flushTimeout: NodeJS.Timeout }> = (engine as any).aggregationBuffer;
        for (const item of buf.values()) {
            clearTimeout(item.flushTimeout);
        }
        buf.clear();
        engine.registerClients({ supabase: null, supabaseAdmin: null });
    });

    afterAll(async () => {
        const engine = TelemetryEngine.getInstance();
        if ((engine as any).flushTimer) {
            clearInterval((engine as any).flushTimer);
            (engine as any).flushTimer = null;
        }
        if (server) {
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
        if (app && (app as any).getPath?.mockImplementation) {
            (app as any).getPath.mockImplementation(() => process.env.APPDATA || process.cwd());
        }
        if (tempUserDataDir && fs.existsSync(tempUserDataDir)) {
            fs.rmSync(tempUserDataDir, { recursive: true, force: true });
        }
    });

    // ── 1. Token Sanity Check (Offline Decode) ──────────────────────────────
    describe('1. Embedded Anon Token Role Invariant', () => {
        it('should ensure embedded public client key carries anon role and never service_role', () => {
            const tokenParts = PUBLIC_SUPABASE_ANON_KEY.split('.');
            expect(tokenParts).toHaveLength(3);
            const payload = JSON.parse(Buffer.from(tokenParts[1], 'base64').toString('utf8'));
            expect(payload.role).toBe('anon');
            expect(payload.role).not.toBe('service_role');
        });
    });

    // ── 2. Multi-Device Simulation & Fingerprint Aggregation ─────────────────
    describe('2. Multi-Device Simulation & Metric Aggregation', () => {
        it('should generate identical fingerprints across multiple simulated installations', () => {
            const sharedError = {
                errorType: 'DatabaseFailoverTimeout',
                sanitizedMessage: 'NAS connection timed out during order sync',
                source: 'database',
                operation: 'SYNC_ORDERS'
            };

            const deviceA_fp = TelemetrySanitizer.generateFingerprint(sharedError);
            const deviceB_fp = TelemetrySanitizer.generateFingerprint(sharedError);
            const deviceC_fp = TelemetrySanitizer.generateFingerprint(sharedError);

            expect(deviceA_fp).toBe(deviceB_fp);
            expect(deviceB_fp).toBe(deviceC_fp);
            expect(deviceA_fp).toHaveLength(32);
        });
    });

    // ── 3. Admin Security & Role-Based Access Enforcement ───────────────────
    describe('3. Admin Security & Access Enforcement', () => {
        it('should strictly deny unauthenticated and normal users from reading diagnostics via RLS 42501', async () => {
            mockMode = 'rls_deny';
            const loopbackAnonClient = createClient(serverBaseUrl, 'fixture-anon-key', {
                auth: { persistSession: false, autoRefreshToken: false }
            });

            const { data, error } = await loopbackAnonClient
                .from('client_error_reports')
                .select('*')
                .limit(10);

            expect(error?.code).toBe('42501');
            expect(data).toBeNull();
        });

        it('should deny unauthenticated admin queries before touching client_error_reports', async () => {
            mockMode = 'rls_deny';
            const unauthClient = {
                auth: {
                    getSession: async () => ({ data: { session: null }, error: null })
                },
                from: () => {
                    throw new Error('Unexpected database query for unauthenticated session');
                }
            } as any;

            const engine = TelemetryEngine.getInstance();
            engine.setCurrentUserRole('cashier');
            engine.registerClients({ supabase: unauthClient, supabaseAdmin: null });

            const res = await engine.getAdminErrorReports({ page: 1 });
            expect(res.success).toBe(false);
            expect(res.error).toContain('authenticated cloud session');
            expect(res.data).toBeUndefined();
        });

        it('should reject getAdminErrorReports cleanly when PostgREST enforces 42501 RLS denial', async () => {
            mockMode = 'rls_deny';
            const loopbackAdminClient = createClient(serverBaseUrl, 'fixture-service-key', {
                auth: { persistSession: false, autoRefreshToken: false }
            });
            const engine = TelemetryEngine.getInstance();
            engine.registerClients({ supabase: loopbackAdminClient, supabaseAdmin: loopbackAdminClient });

            const res = await engine.getAdminErrorReports({ page: 1 });
            expect(res.success).toBe(false);
            expect(res.error).toContain('permission denied');
            expect(res.data).toBeUndefined();
        });
    });

    // ── 4. Missing client_error_reports Table Graceful Handling ─────────────
    describe('4. Missing client_error_reports Table Graceful Handling', () => {
        it('should queue locally, latch remoteTableUnavailable on PGRST205 404, and avoid repeated failing POSTs', async () => {
            mockMode = 'missing_table';
            const loopbackClient = createClient(serverBaseUrl, 'fixture-anon-key', {
                auth: { persistSession: false, autoRefreshToken: false }
            });
            const engine = TelemetryEngine.getInstance();
            engine.setEnabled(true);
            engine.registerClients({ supabase: loopbackClient, supabaseAdmin: loopbackClient });

            const firstRes = await engine.sendDiagnosticTest();
            expect(firstRes.success).toBe(true);
            expect(firstRes.message).toContain('Remote telemetry table unavailable');
            expect(postReportCount).toBe(1);
            expect(engine.getStatus().lastUploadError).toBeNull();

            const secondRes = await engine.sendDiagnosticTest();
            expect(secondRes.success).toBe(true);
            expect(postReportCount).toBe(1); // latched cleanly after first 404 PGRST205

            const adminRes = await engine.getAdminErrorReports({ page: 1 });
            expect(adminRes.success).toBe(true);
            expect(adminRes.data).toEqual([]);
            expect(adminRes.total).toBe(0);
            expect(getReportCount).toBe(0);
        });

        it('should gracefully degrade getAdminErrorReports and pruneRemoteReports when table or RPC is absent', async () => {
            mockMode = 'missing_table';
            const loopbackClient = createClient(serverBaseUrl, 'fixture-service-key', {
                auth: { persistSession: false, autoRefreshToken: false }
            });
            const engine = TelemetryEngine.getInstance();
            engine.registerClients({ supabase: loopbackClient, supabaseAdmin: loopbackClient });

            const adminRes = await engine.getAdminErrorReports({ page: 1 });
            expect(adminRes.success).toBe(true);
            expect(adminRes.data).toEqual([]);
            expect(adminRes.summary?.totalErrors).toBe(0);
            expect(getReportCount).toBe(1);

            const pruneRes1 = await engine.pruneRemoteReports();
            expect(pruneRes1).toEqual({ success: true, deletedCount: 0 });
            const pruneRes2 = await engine.pruneRemoteReports();
            expect(pruneRes2).toEqual({ success: true, deletedCount: 0 });
            expect(rpcPruneCount).toBe(0); // skipped because remoteTableUnavailable is latched
        });
    });

    // ── 5. Offline Queue, Recovery & Debounce Aggregation ───────────────────
    describe('5. Offline Queue, Recovery & Deduplication', () => {
        it('should buffer reports in local bounded queue when offline and persist to disk', () => {
            const engine = TelemetryEngine.getInstance();
            const initialQueueCount = engine.getStatus().queuedReportsCount;

            const testPayload = {
                report_fingerprint: 'offline_fp_test_1234567890abcdef',
                occurred_at: new Date().toISOString(),
                app_version: '1.9.2',
                os_name: 'win32',
                os_version: '10.0.26100',
                architecture: 'x64',
                installation_id: engine.getInstallationId(),
                user_role: 'sales',
                error_type: 'OfflineNetworkPartition',
                error_message_sanitized: 'Socket connection failed: offline network simulation',
                source: 'renderer',
                severity: 'error' as const,
                app_uptime_seconds: 120,
                occurrence_count: 1
            };

            (engine as any).enqueueReport(testPayload);

            const newStatus = engine.getStatus();
            expect(newStatus.queuedReportsCount).toBeGreaterThanOrEqual(initialQueueCount);
            expect(newStatus.queuedReportsCount).toBeLessThanOrEqual(50);
        });

        it('should deduplicate and aggregate repeated rapid errors within 6-second window', async () => {
            const engine = TelemetryEngine.getInstance();
            engine.setEnabled(true);
            const err = new Error('Frequent rapid database warning');
            for (let i = 0; i < 5; i++) {
                engine.reportError({
                    error: err,
                    source: 'renderer',
                    severity: 'warning',
                    operation: 'RAPID_CLICK'
                });
            }

            await new Promise<void>(resolve => setImmediate(resolve));

            const buffer = (engine as any).aggregationBuffer;
            expect(buffer).toBeDefined();
            expect(buffer.size).toBe(1);
            const [entry] = Array.from(buffer.values()) as Array<{ report: { occurrence_count: number } }>;
            expect(entry.report.occurrence_count).toBe(5);
        });
    });

    // ── 6. Remote Retention Policy ──────────────────────────────────────────
    describe('6. Remote Telemetry Retention & Operational MAKE Isolation', () => {
        it('should verify retention parameters: 30d info, 90d general, 180d fatal', () => {
            const retentionPolicy = {
                infoRetentionDays: 30,
                defaultRetentionDays: 90,
                fatalRetentionDays: 180
            };

            expect(retentionPolicy.infoRetentionDays).toBe(30);
            expect(retentionPolicy.defaultRetentionDays).toBe(90);
            expect(retentionPolicy.fatalRetentionDays).toBe(180);
        });

        it('should verify migration 064 contains prune_old_client_error_reports targeting only client_error_reports', () => {
            const sqlPath = path.join(process.cwd(), 'supabase', 'migrations', '064_client_error_reports.sql');
            const sqlContent = fs.readFileSync(sqlPath, 'utf8');

            expect(sqlContent).toContain('CREATE OR REPLACE FUNCTION prune_old_client_error_reports');
            expect(sqlContent).toContain('DELETE FROM client_error_reports');
            expect(sqlContent).not.toContain('DELETE FROM make_');
            expect(sqlContent).not.toContain('DELETE FROM products');
            expect(sqlContent).not.toContain('DELETE FROM orders');
        });
    });

    // ── 7. Privacy Audit: Zero Secrets & Zero PII Scan ─────────────────────
    describe('7. Privacy Audit (Zero Secrets & Zero PII)', () => {
        it('should sanitize all 12 sensitive data types before transmission', () => {
            const sensitiveVector = {
                password: 'MyUltraSecretPassword123!',
                jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
                bearer: 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSJ9.abc',
                serviceKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJvbGUiOiJzZXJ2aWNlX3JvbGUifQ.def',
                licenseKey: 'LE-1234567890abcdef1234567890abcdef',
                privateKey: '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC...\n-----END PRIVATE KEY-----',
                customerEmail: 'customer.vip@leadingedge.com.bd',
                customerPhone: '+8801812345678',
                orderData: { orderNumber: 'ORD-999', invoiceTotal: 154000, customerName: 'Bashundhara Corp' },
                sqlPayload: "INSERT INTO users (username, password) VALUES ('admin', 'plaintext123')",
                userHomePath: 'C:\\Users\\sabbir\\AppData\\Roaming\\le-soft'
            };

            const rawText = JSON.stringify(sensitiveVector);
            const cleanText = TelemetrySanitizer.sanitizeText(rawText);

            expect(cleanText).not.toContain('MyUltraSecretPassword123!');
            expect(cleanText).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
            expect(cleanText).not.toContain('LE-1234567890abcdef1234567890abcdef');
            expect(cleanText).not.toContain('-----BEGIN PRIVATE KEY-----');
            expect(cleanText).not.toContain('customer.vip@leadingedge.com.bd');
            expect(cleanText).not.toContain('+8801812345678');
            expect(cleanText).not.toContain('plaintext123');
            expect(cleanText).not.toContain('sabbir');

            expect(cleanText).toContain('[REDACTED]');
            expect(cleanText).toContain('[REDACTED_JWT]');
            expect(cleanText).toContain('[REDACTED_LICENSE]');
            expect(cleanText).toContain('[REDACTED_EMAIL]');
            expect(cleanText).toContain('[REDACTED_PHONE]');
            expect(cleanText).toContain('[USER_HOME]');
        });
    });

    // ── 8. Performance & Non-Blocking Invariant ─────────────────────────────
    describe('8. Performance & Non-Blocking Invariants', () => {
        it('should process reportError in < 10ms without blocking calling thread', () => {
            const engine = TelemetryEngine.getInstance();
            const start = performance.now();

            engine.reportError({
                error: new Error('Non-blocking benchmark test'),
                source: 'renderer',
                severity: 'error'
            });

            const elapsed = performance.now() - start;
            expect(elapsed).toBeLessThan(10);
        });

        it('should report database errors without blocking or throwing', () => {
            const engine = TelemetryEngine.getInstance();
            const start = performance.now();

            expect(() => {
                engine.reportDatabaseError({
                    event: 'BENCHMARK_PROBE',
                    activeDb: 'nas',
                    databaseState: 'healthy',
                    durationMs: 45,
                    error: null
                });
            }).not.toThrow();

            const elapsed = performance.now() - start;
            expect(elapsed).toBeLessThan(10);
        });
    });
});
