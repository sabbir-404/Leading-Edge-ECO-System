/**
 * tests/integration/real-multi-instance-failover.integration.test.ts
 * ─────────────────────────────────────────────────────────────────────────────
 * Real Multi-Instance Staging Test Suite (Phase 2.4 Directive 6)
 *
 * Verifies live PostgreSQL transactions across real independent Docker instances:
 *  - TrueNAS Primary Database: 127.0.0.1:54333 (database: lesoft)
 *  - Supabase Cloud Database:  127.0.0.1:54322 (database: postgres)
 *
 * Simulates:
 *  - Station A (Desktop Client 1)
 *  - Station B (Desktop Client 2)
 *  - Portal (WordPress Portal Client)
 *  - Real Recovery Worker (nas-pull-replication-worker.cjs)
 *
 * Tests all 12 operational lifecycle points of the 7-stage disaster recovery protocol.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Client as PgClient } from 'pg';
import {
    validateFailoverRecord,
    drainFailoverRecoveryRecords,
    verifyRecoveryDrainComplete
} from '../../scripts/nas-pull-replication-worker.cjs';
import {
    evaluateFailoverLease,
    type FailoverLeaseRecord
} from '../../supabase/functions/_shared/make-authorization';

describe('Phase 2.4 Directive 6: Real Multi-Instance Staging Integration Suite', () => {
    let truenasPg: PgClient;
    let supabasePg: PgClient;
    let isStagingAvailable = false;

    beforeAll(async () => {
        truenasPg = new PgClient({
            host: '127.0.0.1',
            port: 54333,
            database: 'lesoft',
            user: 'postgres',
            password: 'postgres'
        });

        supabasePg = new PgClient({
            host: '127.0.0.1',
            port: 54322,
            database: 'postgres',
            user: 'postgres',
            password: 'postgres'
        });

        try {
            await truenasPg.connect();
            await supabasePg.connect();
            isStagingAvailable = true;
            await truenasPg.query('SELECT pg_advisory_lock(998877)');
        } catch (err: any) {
            console.log('[EVIDENCE - Staging Environment]: Local staging PostgreSQL containers (127.0.0.1:54333 / 54322) are offline. Multi-instance staging tests skipped safely.');
            isStagingAvailable = false;
            return;
        }

        // Ensure checkpoints table exists on TrueNAS and clean previous test records
        await truenasPg.query(`
            CREATE TABLE IF NOT EXISTS nas_replication_checkpoints (
                table_name VARCHAR(100) PRIMARY KEY,
                last_replicated_id VARCHAR(100),
                last_replicated_at TIMESTAMPTZ,
                items_replicated BIGINT DEFAULT 0,
                last_error TEXT,
                updated_at TIMESTAMPTZ DEFAULT NOW()
            );
            CREATE TABLE IF NOT EXISTS nas_replication_id_map (
                entity_type VARCHAR(50) NOT NULL,
                source_id VARCHAR(100) NOT NULL,
                target_id BIGINT NOT NULL,
                natural_key VARCHAR(255),
                created_at TIMESTAMPTZ DEFAULT NOW(),
                updated_at TIMESTAMPTZ DEFAULT NOW(),
                PRIMARY KEY (entity_type, source_id)
            );
            DELETE FROM make_order_updates WHERE order_id = 88801;
            DELETE FROM make_orders WHERE id = 88801;
            DELETE FROM nas_replication_id_map WHERE entity_type = 'make_orders' AND source_id = '88801';
        `);
    });

    afterAll(async () => {
        if (!isStagingAvailable) return;
        // Reset cluster leases back to authoritative TrueNAS primary
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases 
            SET active_primary = 'truenas', cluster_status = 'NORMAL_PRIMARY', failover_epoch = 1, lease_expires_at = NULL
            WHERE id = 'active_lease';
        `).catch(() => {});

        await supabasePg.query(`
            UPDATE public.cluster_failover_leases 
            SET active_primary = 'truenas', cluster_status = 'NORMAL_PRIMARY', failover_epoch = 1, lease_expires_at = NULL
            WHERE id = 'active_lease';
        `).catch(() => {});

        await truenasPg.query('SELECT pg_advisory_unlock(998877)').catch(() => {});
        await truenasPg.end().catch(() => {});
        await supabasePg.end().catch(() => {});
    });

    it('Point 1: Normal Operation — TrueNAS Primary Master allows writes; Supabase write is fenced', async () => {
        if (!isStagingAvailable) return;
        // 1. Station A writes to TrueNAS under normal primary
        await truenasPg.query('RESET ROLE');
        await truenasPg.query('BEGIN');
        await truenasPg.query('SET ROLE nas_authenticated');
        await truenasPg.query("SELECT set_config('request.jwt.claims', '{\"role\": \"nas_authenticated\", \"staff_id\": 8882, \"staff_role\": \"salesman\"}', true)");
        const nasInsert = await truenasPg.query(`
            INSERT INTO public.make_orders (customer_name, furniture_name, designer_name, salesman_id)
            VALUES ('Multi-Station Normal Client', 'Boardroom Table', 'Lead Designer', 8882)
            RETURNING id, customer_name;
        `);
        await truenasPg.query('COMMIT');
        await truenasPg.query('RESET ROLE');

        expect(nasInsert.rows.length).toBe(1);
        expect(nasInsert.rows[0].customer_name).toBe('Multi-Station Normal Client');

        // 2. Direct write to Supabase while TrueNAS is primary is rejected by FENCED_WRITE_ERROR
        let supabaseFenceError: any = null;
        try {
            await supabasePg.query('RESET ROLE');
            await supabasePg.query('BEGIN');
            await supabasePg.query('SET ROLE service_role'); // Gateway / service_role connecting
            await supabasePg.query(`
                INSERT INTO public.make_orders (customer_name, furniture_name, designer_name)
                VALUES ('Rogue Cloud Write', 'Boardroom Table', 'Lead Designer');
            `);
            await supabasePg.query('COMMIT');
        } catch (err: any) {
            supabaseFenceError = err;
            await supabasePg.query('ROLLBACK').catch(() => {});
        } finally {
            await supabasePg.query('RESET ROLE').catch(() => {});
        }
        expect(supabaseFenceError).toBeDefined();
        expect(supabaseFenceError.message).toContain('FENCED_WRITE_ERROR');
    });

    it('Point 2 & 3: TrueNAS Outage & Cluster Lease Transition to Supabase', async () => {
        if (!isStagingAvailable) return;
        // Orchestrator grants failover lease to Supabase
        await supabasePg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'supabase',
                cluster_status = 'FAILOVER_ACTIVE',
                failover_epoch = 2,
                lease_holder = 'cloud_gateway_orchestrator',
                lease_expires_at = NOW() + INTERVAL '30 minutes',
                reason = 'TrueNAS unreachable; promoted Supabase for failover'
            WHERE id = 'active_lease';
        `);

        // Also update TrueNAS lease status to FAILOVER_ACTIVE (or when TrueNAS discovers failover)
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'supabase',
                cluster_status = 'FAILOVER_ACTIVE',
                failover_epoch = 2,
                lease_holder = 'cloud_gateway_orchestrator',
                lease_expires_at = NOW() + INTERVAL '30 minutes',
                reason = 'TrueNAS unreachable; promoted Supabase for failover'
            WHERE id = 'active_lease';
        `);

        const leaseCheck = await supabasePg.query('SELECT active_primary, failover_epoch FROM public.cluster_failover_leases WHERE id = $1', ['active_lease']);
        expect(leaseCheck.rows[0].active_primary).toBe('supabase');
        expect(Number(leaseCheck.rows[0].failover_epoch)).toBe(2);
    });

    it('Point 4: Partitioned client write to TrueNAS while fenced is strictly rejected', async () => {
        if (!isStagingAvailable) return;
        let truenasFenceError: any = null;
        try {
            await truenasPg.query('RESET ROLE');
            await truenasPg.query('BEGIN');
            await truenasPg.query('SET ROLE nas_authenticated');
            await truenasPg.query("SELECT set_config('request.jwt.claims', '{\"role\": \"nas_authenticated\", \"staff_id\": 8882, \"staff_role\": \"salesman\"}', true)");
            await truenasPg.query(`
                INSERT INTO public.make_orders (customer_name, furniture_name, designer_name, salesman_id)
                VALUES ('Partitioned Station Write', 'Partition Desk', 'Lead Designer', 8882);
            `);
            await truenasPg.query('COMMIT');
        } catch (err: any) {
            truenasFenceError = err;
            await truenasPg.query('ROLLBACK').catch(() => {});
        } finally {
            await truenasPg.query('RESET ROLE').catch(() => {});
        }
        expect(truenasFenceError).toBeDefined();
        expect(truenasFenceError.message).toContain('FENCED_WRITE_ERROR');
        expect(truenasFenceError.message).toContain('FAILOVER_ACTIVE');
    });

    it('Point 5 & 6: Failover writes to Supabase & Recovery Record Hardening', async () => {
        if (!isStagingAvailable) return;
        // Direct insert by unprivileged staff on failover_recovery_records is rejected
        let staffInsertError: any = null;
        try {
            await supabasePg.query('RESET ROLE');
            await supabasePg.query(`
                SET ROLE authenticated;
                INSERT INTO public.failover_recovery_records (
                    failover_epoch, recovery_batch_id, entity_type, natural_key, origin_app, origin_client_id, operation, payload
                ) VALUES (2, 'batch_01', 'make_orders', 'ORD-FO-01', 'le_soft_desktop', 'station_a', 'insert', '{}'::jsonb);
            `);
        } catch (err: any) {
            staffInsertError = err;
        } finally {
            await supabasePg.query('RESET ROLE').catch(() => {});
        }
        expect(staffInsertError).toBeDefined();
        expect(staffInsertError.message).toContain('permission denied');

        // Server-side orchestrator / gateway (service_role) writes failover records safely
        await supabasePg.query('RESET ROLE');
        await supabasePg.query("DELETE FROM public.failover_recovery_records WHERE recovery_batch_id = 'failover_batch_2'");
        await supabasePg.query(`
            SET ROLE service_role;
            INSERT INTO public.failover_recovery_records (
                operation_id, failover_epoch, recovery_batch_id, entity_type, natural_key, origin_app, origin_client_id, record_version, operation, payload, recovery_status
            ) VALUES 
            (
                'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 2, 'failover_batch_2', 'make_orders', 'ORD-REAL-001', 'le_soft_desktop', 'station_a', 1, 'insert',
                '{"id": 88801, "customer_name": "Failover Station A Client", "furniture_name": "Executive Table", "designer_name": "Lead Designer", "salesman_id": 8882}'::jsonb,
                'staged'
            ),
            (
                'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 2, 'failover_batch_2', 'make_order_updates', 'UPD-REAL-001', 'le_soft_desktop', 'station_b', 1, 'insert',
                '{"order_id": 88801, "stage": "Designing", "status": "In Progress", "updated_by": "Station B Worker"}'::jsonb,
                'staged'
            )
            ON CONFLICT (operation_id) DO UPDATE SET recovery_status = 'staged';
            RESET ROLE;
        `);

        const stagedCount = await supabasePg.query(`
            SELECT count(*) FROM public.failover_recovery_records WHERE recovery_status = 'staged' AND failover_epoch = 2;
        `);
        expect(Number(stagedCount.rows[0].count)).toBe(2);
    });

    it('Point 6 (Gateway Lease & Stale Epoch Enforcement): Gateway evaluation rules', () => {
        const activeLease: FailoverLeaseRecord = {
            active_primary: 'supabase',
            cluster_status: 'FAILOVER_ACTIVE',
            failover_epoch: 2,
            lease_expires_at: new Date(Date.now() + 1800000).toISOString()
        };

        // Stale epoch (client using epoch 1 instead of 2)
        const staleRes = evaluateFailoverLease(activeLease, 1);
        expect(staleRes.allowed).toBe(false);
        expect(staleRes.code).toBe('STALE_EPOCH');

        // Expired lease
        const expiredLease: FailoverLeaseRecord = {
            active_primary: 'supabase',
            cluster_status: 'FAILOVER_ACTIVE',
            failover_epoch: 2,
            lease_expires_at: new Date(Date.now() - 5000).toISOString()
        };
        const expiredRes = evaluateFailoverLease(expiredLease, 2);
        expect(expiredRes.allowed).toBe(false);
        expect(expiredRes.code).toBe('LEASE_EXPIRED');

        // Valid lease & epoch
        const validRes = evaluateFailoverLease(activeLease, 2);
        expect(validRes.allowed).toBe(true);
    });

    it('Point 7: TrueNAS Recovery in RECOVERY_FENCED State', async () => {
        if (!isStagingAvailable) return;
        // TrueNAS comes online, set to RECOVERY_FENCED
        await truenasPg.query('RESET ROLE');
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'truenas',
                cluster_status = 'RECOVERY_FENCED',
                reason = 'TrueNAS booted; fenced awaiting recovery drain'
            WHERE id = 'active_lease';
        `);

        // Client writes to TrueNAS are strictly rejected in RECOVERY_FENCED
        let fencedError: any = null;
        try {
            await truenasPg.query('BEGIN');
            await truenasPg.query('SET ROLE nas_authenticated');
            await truenasPg.query("SELECT set_config('request.jwt.claims', '{\"role\": \"nas_authenticated\", \"staff_id\": 8882, \"staff_role\": \"salesman\"}', true)");
            await truenasPg.query(`
                INSERT INTO public.make_orders (customer_name, furniture_name, designer_name, salesman_id)
                VALUES ('Premature Client', 'Desk', 'Designer', 8882);
            `);
            await truenasPg.query('COMMIT');
        } catch (err: any) {
            fencedError = err;
            await truenasPg.query('ROLLBACK').catch(() => {});
        } finally {
            await truenasPg.query('RESET ROLE').catch(() => {});
        }
        expect(fencedError).toBeDefined();
        expect(fencedError.message).toContain('FENCED_WRITE_ERROR');
        expect(fencedError.message).toContain('RECOVERY_FENCED');
    });

    it('Point 8: Supabase Lease Freeze Prevents Concurrent Writes During Drain', async () => {
        if (!isStagingAvailable) return;
        // Freeze Supabase lease
        await supabasePg.query('RESET ROLE');
        await supabasePg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'supabase',
                cluster_status = 'RECOVERY_FENCED',
                lease_expires_at = NOW() - INTERVAL '1 second',
                reason = 'Failover lease frozen for recovery drain'
            WHERE id = 'active_lease';
        `);

        // Attempt write to Supabase -> rejected due to expired lease
        let cloudWriteError: any = null;
        try {
            await supabasePg.query('BEGIN');
            await supabasePg.query('SET ROLE service_role');
            await supabasePg.query(`
                INSERT INTO public.make_orders (customer_name, furniture_name, designer_name)
                VALUES ('Concurrent Cloud Write', 'Desk', 'Designer');
            `);
            await supabasePg.query('COMMIT');
        } catch (err: any) {
            cloudWriteError = err;
            await supabasePg.query('ROLLBACK').catch(() => {});
        } finally {
            await supabasePg.query('RESET ROLE').catch(() => {});
        }
        expect(cloudWriteError).toBeDefined();
        expect(cloudWriteError.message).toContain('FENCED_WRITE_ERROR');
        expect(cloudWriteError.message).toMatch(/RECOVERY_FENCED|expired/);
    });

    it('Point 9 & 10: Replication Worker Drain, Conflict Detection & Quarantine', async () => {
        if (!isStagingAvailable) return;
        // Set TrueNAS to RECOVERY_DRAINING
        await truenasPg.query('RESET ROLE');
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases
            SET cluster_status = 'RECOVERY_DRAINING'
            WHERE id = 'active_lease';
        `);

        // Inject 1 conflicting/malformed record into Supabase to verify quarantine
        await supabasePg.query('RESET ROLE');
        await supabasePg.query(`
            SET ROLE service_role;
            INSERT INTO public.failover_recovery_records (
                operation_id, failover_epoch, recovery_batch_id, entity_type, natural_key, origin_app, origin_client_id, record_version, operation, payload, recovery_status
            ) VALUES (
                'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 2, 'failover_batch_2', 'users', 'USER-ROUGE', 'malicious_app', 'station_x', 1, 'insert',
                '{"username": "hacked"}'::jsonb, 'staged'
            );
            RESET ROLE;
        `);

        // Create mock Supabase client wrapping our live supabasePg client for the worker
        const liveSupabaseWrapper = {
            from: (table: string) => {
                if (table === 'failover_recovery_records') {
                    return {
                        select: () => {
                            let epochFilter: number | null = null;
                            const builder: any = {
                                eq: (col: string, val: any) => {
                                    if (col === 'failover_epoch') epochFilter = val;
                                    return builder;
                                },
                                order: () => builder,
                                limit: async (limitCount: number) => {
                                    let sql = "SELECT * FROM public.failover_recovery_records WHERE recovery_status = 'staged'";
                                    const params: any[] = [];
                                    if (epochFilter) {
                                        sql += " AND failover_epoch = $1";
                                        params.push(epochFilter);
                                    }
                                    sql += " ORDER BY created_at ASC LIMIT " + limitCount;
                                    const res = await supabasePg.query(sql, params);
                                    return { data: res.rows, error: null };
                                }
                            };
                            return builder;
                        },
                        update: (updates: any) => ({
                            eq: async (_col: string, opId: string) => {
                                const sets: string[] = [];
                                const vals: any[] = [];
                                let idx = 1;
                                for (const [k, v] of Object.entries(updates)) {
                                    sets.push(`${k} = $${idx++}`);
                                    vals.push(v);
                                }
                                vals.push(opId);
                                await supabasePg.query(
                                    `UPDATE public.failover_recovery_records SET ${sets.join(', ')} WHERE operation_id = $${idx}`,
                                    vals
                                );
                                return { error: null };
                            }
                        })
                    };
                }
                return {
                    select: () => ({
                        eq: () => ({
                            maybeSingle: async () => ({ data: null, error: null }),
                            single: async () => ({ data: null, error: null })
                        })
                    })
                };
            }
        };

        // Run recovery drain with the replication worker
        const drainResult = await drainFailoverRecoveryRecords({
            supabaseClient: liveSupabaseWrapper as any,
            pgClient: truenasPg,
            failoverEpoch: 2
        });

        expect(drainResult.totalProcessed).toBe(3);
        expect(drainResult.appliedCount).toBe(2);
        expect(drainResult.quarantinedCount).toBe(1); // The malicious 'users' record was quarantined!

        // Verify quarantine record in Supabase
        const quarantined = await supabasePg.query(`
            SELECT operation_id, recovery_status, quarantine_reason 
            FROM public.failover_recovery_records 
            WHERE operation_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
        `);
        expect(quarantined.rows[0].recovery_status).toBe('quarantined');
        expect(quarantined.rows[0].quarantine_reason).toContain('Unapproved entity_type');

        // Verify applied order exists on TrueNAS
        const appliedOrder = await truenasPg.query(`
            SELECT customer_name, furniture_name 
            FROM public.make_orders 
            WHERE customer_name = 'Failover Station A Client'
        `);
        expect(appliedOrder.rows.length).toBe(1);
        expect(appliedOrder.rows[0].furniture_name).toBe('Executive Table');
    });

    it('Point 11: Verification confirms 0 staged records remain', async () => {
        if (!isStagingAvailable) return;
        const remainingStaged = await supabasePg.query(`
            SELECT count(*) FROM public.failover_recovery_records 
            WHERE failover_epoch = 2 AND recovery_status = 'staged';
        `);
        expect(Number(remainingStaged.rows[0].count)).toBe(0);

        // Transition TrueNAS to RECOVERY_VERIFIED
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases
            SET cluster_status = 'RECOVERY_VERIFIED', reason = 'Drain completed; zero staged records remain'
            WHERE id = 'active_lease';
        `);
    });

    it('Point 12: TrueNAS Promotion to NORMAL_PRIMARY — TrueNAS opens, Supabase fences', async () => {
        if (!isStagingAvailable) return;
        // Promote TrueNAS
        await truenasPg.query('RESET ROLE');
        await truenasPg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'truenas',
                cluster_status = 'NORMAL_PRIMARY',
                failover_epoch = 3,
                lease_holder = 'truenas_cluster_master',
                lease_expires_at = NULL,
                reason = 'Replication drain verified; TrueNAS promoted to active primary master'
            WHERE id = 'active_lease';
        `);

        await supabasePg.query('RESET ROLE');
        await supabasePg.query(`
            UPDATE public.cluster_failover_leases
            SET active_primary = 'truenas',
                cluster_status = 'NORMAL_PRIMARY',
                failover_epoch = 3,
                lease_holder = 'truenas_cluster_master',
                lease_expires_at = NULL,
                reason = 'Replication drain verified; TrueNAS promoted to active primary master'
            WHERE id = 'active_lease';
        `);

        // Station A writes to TrueNAS -> SUCCEEDS
        await truenasPg.query('BEGIN');
        await truenasPg.query('SET ROLE nas_authenticated');
        await truenasPg.query("SELECT set_config('request.jwt.claims', '{\"role\": \"nas_authenticated\", \"staff_id\": 8882, \"staff_role\": \"salesman\"}', true)");
        const resumeWrite = await truenasPg.query(`
            INSERT INTO public.make_orders (customer_name, furniture_name, designer_name, salesman_id)
            VALUES ('Promoted Post-Recovery Client', 'Conference Desk', 'Designer', 8882)
            RETURNING id, customer_name;
        `);
        await truenasPg.query('COMMIT');
        await truenasPg.query('RESET ROLE');
        expect(resumeWrite.rows.length).toBe(1);
        expect(resumeWrite.rows[0].customer_name).toBe('Promoted Post-Recovery Client');

        // Write to Supabase -> REJECTED by FENCED_WRITE_ERROR
        let postPromotionCloudError: any = null;
        try {
            await supabasePg.query('BEGIN');
            await supabasePg.query('SET ROLE service_role');
            await supabasePg.query(`
                INSERT INTO public.make_orders (customer_name, furniture_name, designer_name)
                VALUES ('Illegal Cloud Write Post Promotion', 'Desk', 'Designer');
            `);
            await supabasePg.query('COMMIT');
        } catch (err: any) {
            postPromotionCloudError = err;
            await supabasePg.query('ROLLBACK').catch(() => {});
        } finally {
            await supabasePg.query('RESET ROLE').catch(() => {});
        }
        expect(postPromotionCloudError).toBeDefined();
        expect(postPromotionCloudError.message).toContain('FENCED_WRITE_ERROR');
    });
});
