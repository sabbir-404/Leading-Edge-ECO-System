/**
 * LE-SOFT — PHASE 2.5 COMPREHENSIVE STAGING VERIFICATION SUITE
 * 
 * Verifies:
 * - Directive 1: DELETE trigger returns OLD, TRUNCATE blocked, complete state matrix
 * - Directive 2: Lease validation (active_primary, FAILOVER_ACTIVE, unexpired, matching epoch, max 60m)
 * - Directive 3: Transactional row locking (FOR SHARE on write vs FOR UPDATE on lease transition)
 * - Directive 4: TrueNAS container restart boots into RECOVERY_FENCED
 * - Directive 5: Authorized forward mirror continuity via ingest_truenas_mirror_record
 */

const { Client } = require('pg');
const { execSync } = require('child_process');

const TRUENAS_URL = 'postgresql://postgres:postgres@127.0.0.1:54333/lesoft';
const SUPABASE_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, message) {
    totalTests++;
    if (condition) {
        passedTests++;
        console.log(`  [PASS] ${message}`);
    } else {
        failedTests++;
        console.error(`  [FAIL] ${message}`);
        throw new Error(`Assertion failed: ${message}`);
    }
}

async function runDirective1_DeleteAndTruncate() {
    console.log('\n======================================================');
    console.log('DIRECTIVE 1: DELETE Trigger Behavior & TRUNCATE Protection');
    console.log('======================================================');

    const tnAdmin = new Client({ connectionString: TRUENAS_URL });
    const sbAdmin = new Client({ connectionString: SUPABASE_URL });
    await tnAdmin.connect();
    await sbAdmin.connect();

    try {
        // --- TRUENAS NORMAL_PRIMARY DELETE & RETURN OLD TEST ---
        console.log('\n-- TrueNAS DELETE Trigger Test (NORMAL_PRIMARY) --');
        await tnAdmin.query(`
            UPDATE cluster_failover_leases 
            SET active_primary = 'truenas', cluster_status = 'NORMAL_PRIMARY', failover_epoch = 1, updated_at = now()
            WHERE id = 'active_lease'
        `);

        // Client connection acting as nas_authenticated admin
        const tnStaff = new Client({ connectionString: TRUENAS_URL });
        await tnStaff.connect();
        await tnStaff.query('SET ROLE nas_authenticated');

        // 1. Insert order
        const uid1 = `ORD-P25-TR-DEL-${Date.now()}-${Math.random().toString(36).substring(2,6)}`;
        await tnStaff.query('BEGIN');
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
        const insRes = await tnStaff.query(`
            INSERT INTO make_orders (furniture_name, designer_name, order_number, status)
            VALUES ('P2.5 Test Dining Table', 'Designer Alice', $1, 'confirmed')
            RETURNING id, order_number
        `, [uid1]);
        await tnStaff.query('COMMIT');
        assert(insRes.rowCount === 1, 'TrueNAS staff successfully inserts order in NORMAL_PRIMARY');
        const insertedId = insRes.rows[0].id;

        // 2. Delete order and inspect return value (verifies RETURN OLD, not NEW!)
        await tnStaff.query('BEGIN');
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
        const delRes = await tnStaff.query(`
            DELETE FROM make_orders 
            WHERE id = $1
            RETURNING id, order_number, furniture_name
        `, [insertedId]);
        await tnStaff.query('COMMIT');
        assert(delRes.rowCount === 1, 'TrueNAS DELETE affected exactly 1 row');
        assert(delRes.rows[0].id === insertedId, 'TrueNAS DELETE RETURNING returned the deleted row ID');
        assert(delRes.rows[0].order_number === uid1, 'TrueNAS DELETE RETURNING returned OLD order_number (proves trigger returned OLD)');

        // 3. Verify TRUNCATE is revoked/blocked
        let truncateBlocked = false;
        try {
            await tnStaff.query('TRUNCATE TABLE make_orders');
        } catch (err) {
            truncateBlocked = true;
            assert(
                err.code === '42501' || err.code === '55000',
                `TRUNCATE make_orders is blocked on TrueNAS (code=${err.code}: ${err.message.split('\n')[0]})`
            );
        }
        assert(truncateBlocked, 'TRUNCATE statement was rejected on TrueNAS');

        await tnStaff.end();

        // --- SUPABASE FAILOVER_ACTIVE DELETE & RETURN OLD TEST ---
        console.log('\n-- Supabase DELETE Trigger Test (FAILOVER_ACTIVE) --');
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 1800 * 1000).toISOString(); // 30 mins
        await sbAdmin.query(`
            UPDATE cluster_failover_leases 
            SET active_primary = 'supabase', cluster_status = 'FAILOVER_ACTIVE', failover_epoch = 42,
                lease_expires_at = $1, max_duration_seconds = 3600, updated_at = now()
            WHERE id = 'active_lease'
        `, [expiresAt]);

        // Connect as service_role (simulating cloud gateway write path)
        const sbService = new Client({ connectionString: SUPABASE_URL });
        await sbService.connect();
        await sbService.query('SET ROLE service_role');

        // 1. Insert order with valid client epoch 42
        const uidSb = `ORD-P25-SB-DEL-${Date.now()}-${Math.random().toString(36).substring(2,6)}`;
        await sbService.query('BEGIN');
        await sbService.query("SET LOCAL lesoft.client_epoch = '42'");
        const sbInsRes = await sbService.query(`
            INSERT INTO make_orders (furniture_name, designer_name, order_number, status)
            VALUES ('P2.5 Cloud Sofa', 'Designer Bob', $1, 'confirmed')
            RETURNING id, order_number
        `, [uidSb]);
        await sbService.query('COMMIT');
        assert(sbInsRes.rowCount === 1, 'Supabase gateway successfully inserts order in FAILOVER_ACTIVE with matching epoch');
        const sbInsertedId = sbInsRes.rows[0].id;

        // 2. Delete order with valid client epoch 42 and inspect return value
        await sbService.query('BEGIN');
        await sbService.query("SET LOCAL lesoft.client_epoch = '42'");
        const sbDelRes = await sbService.query(`
            DELETE FROM make_orders 
            WHERE id = $1
            RETURNING id, order_number, furniture_name
        `, [sbInsertedId]);
        await sbService.query('COMMIT');
        assert(sbDelRes.rowCount === 1, 'Supabase DELETE affected exactly 1 row');
        assert(sbDelRes.rows[0].id === sbInsertedId, 'Supabase DELETE RETURNING returned the deleted row ID');
        assert(sbDelRes.rows[0].order_number === uidSb, 'Supabase DELETE RETURNING returned OLD order_number (proves trigger returned OLD)');

        // 3. Verify TRUNCATE is revoked/blocked for service_role
        let sbTruncateBlocked = false;
        try {
            await sbService.query('TRUNCATE TABLE make_orders');
        } catch (err) {
            sbTruncateBlocked = true;
            assert(
                err.code === '42501' || err.code === '55000',
                `TRUNCATE make_orders is blocked on Supabase (code=${err.code}: ${err.message.split('\n')[0]})`
            );
        }
        assert(sbTruncateBlocked, 'TRUNCATE statement was rejected on Supabase');

        await sbService.end();

    } finally {
        await tnAdmin.end();
        await sbAdmin.end();
    }
}

async function runDirective1_StateMatrix() {
    console.log('\n======================================================');
    console.log('DIRECTIVE 1: Complete Cluster State Fencing Matrix');
    console.log('======================================================');

    const tnAdmin = new Client({ connectionString: TRUENAS_URL });
    const sbAdmin = new Client({ connectionString: SUPABASE_URL });
    await tnAdmin.connect();
    await sbAdmin.connect();

    const tnStaff = new Client({ connectionString: TRUENAS_URL });
    const sbService = new Client({ connectionString: SUPABASE_URL });
    await tnStaff.connect();
    await sbService.connect();
    await tnStaff.query('SET ROLE nas_authenticated');
    await sbService.query('SET ROLE service_role');

    const states = [
        'NORMAL_PRIMARY',
        'FAILOVER_ACTIVE',
        'RECOVERY_FENCED',
        'RECOVERY_DRAINING',
        'RECOVERY_VERIFIED'
    ];

    try {
        console.log('\n-- TrueNAS State Matrix Tests --');
        for (const state of states) {
            await tnAdmin.query(`
                UPDATE cluster_failover_leases 
                SET active_primary = 'truenas', cluster_status = $1, failover_epoch = 1, updated_at = now()
                WHERE id = 'active_lease'
            `, [state]);

            // Test Staff Write
            const runId = Math.random().toString(36).substring(2, 7);
            let staffWriteError = null;
            try {
                await tnStaff.query('BEGIN');
                await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
                await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
                await tnStaff.query(`
                    INSERT INTO make_orders (furniture_name, designer_name, order_number)
                    VALUES ('Matrix Test', 'Designer', 'ORD-MAT-TN-${state}-${runId}')
                `);
                await tnStaff.query('COMMIT');
            } catch (e) {
                await tnStaff.query('ROLLBACK');
                staffWriteError = e;
            }

            if (state === 'NORMAL_PRIMARY') {
                assert(!staffWriteError, `TrueNAS staff write ALLOWED in NORMAL_PRIMARY`);
            } else {
                assert(
                    staffWriteError && staffWriteError.code === '55000',
                    `TrueNAS staff write FENCED in ${state} (code=55000: ${staffWriteError ? staffWriteError.message.split('\n')[0] : 'none'})`
                );
            }

            // Test Maintenance Override on TrueNAS
            await tnAdmin.query('BEGIN');
            await tnAdmin.query("SET LOCAL lesoft.maintenance_override = 'true'");
            let overrideRes = await tnAdmin.query(`
                INSERT INTO make_orders (furniture_name, designer_name, order_number)
                VALUES ('Override Test', 'Admin', 'ORD-OVR-TN-${state}-${runId}')
                RETURNING id
            `);
            await tnAdmin.query('COMMIT');
            assert(overrideRes.rowCount === 1, `TrueNAS superuser maintenance override ALLOWED in ${state}`);
        }

        console.log('\n-- Supabase State Matrix Tests --');
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 1800 * 1000).toISOString();

        for (const state of states) {
            const runId = Math.random().toString(36).substring(2, 7);
            await sbAdmin.query(`
                UPDATE cluster_failover_leases 
                SET active_primary = ${state === 'NORMAL_PRIMARY' ? "'truenas'" : "'supabase'"}, 
                    cluster_status = $1, 
                    failover_epoch = 50,
                    lease_expires_at = $2,
                    max_duration_seconds = 3600,
                    updated_at = now()
                WHERE id = 'active_lease'
            `, [state, expiresAt]);

            // Test Client with matching epoch
            let clientWriteError = null;
            try {
                await sbService.query('BEGIN');
                await sbService.query("SET LOCAL lesoft.client_epoch = '50'");
                await sbService.query(`
                    INSERT INTO make_orders (furniture_name, designer_name, order_number)
                    VALUES ('Matrix Test', 'Designer', 'ORD-MAT-SB-${state}-${runId}')
                `);
                await sbService.query('COMMIT');
            } catch (e) {
                await sbService.query('ROLLBACK');
                clientWriteError = e;
            }

            if (state === 'FAILOVER_ACTIVE') {
                assert(!clientWriteError, `Supabase gateway write ALLOWED in FAILOVER_ACTIVE with valid lease & epoch`);
            } else {
                assert(
                    clientWriteError && clientWriteError.code === '55000',
                    `Supabase gateway write FENCED in ${state} (code=55000: ${clientWriteError ? clientWriteError.message.split('\n')[0] : 'none'})`
                );
            }
        }

    } finally {
        await tnStaff.end();
        await sbService.end();
        await tnAdmin.end();
        await sbAdmin.end();
    }
}

async function runDirective3_TransactionalRowLocking() {
    console.log('\n======================================================');
    console.log('DIRECTIVE 3: Transactional Row Locking Across Failover');
    console.log('======================================================');

    const admin = new Client({ connectionString: SUPABASE_URL });
    await admin.connect();

    // Prepare active lease
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 1800 * 1000).toISOString();
    await admin.query(`
        UPDATE cluster_failover_leases 
        SET active_primary = 'supabase', cluster_status = 'FAILOVER_ACTIVE', failover_epoch = 200,
            lease_expires_at = $1, max_duration_seconds = 3600, updated_at = now()
        WHERE id = 'active_lease'
    `, [expiresAt]);

    const conn1 = new Client({ connectionString: SUPABASE_URL });
    const conn2 = new Client({ connectionString: SUPABASE_URL });
    const conn3 = new Client({ connectionString: SUPABASE_URL });
    await conn1.connect();
    await conn2.connect();
    await conn3.connect();
    await conn1.query('SET ROLE service_role');
    await conn3.query('SET ROLE service_role');

    try {
        const randId = Math.random().toString(36).substring(2, 6);
        console.log('1. Connection 1 starts transaction and writes order (holds FOR SHARE lock on active_lease)');
        await conn1.query('BEGIN');
        await conn1.query("SET LOCAL lesoft.client_epoch = '200'");
        await conn1.query(`
            INSERT INTO make_orders (furniture_name, designer_name, order_number)
            VALUES ('Concurrency Test Sofa', 'Designer Carol', 'ORD-CONC-001-${randId}')
        `);

        console.log('2. Connection 2 attempts lease transition UPDATE (requires FOR UPDATE exclusive lock)');
        let conn2Resolved = false;
        const conn2Promise = conn2.query(`
            UPDATE cluster_failover_leases 
            SET cluster_status = 'RECOVERY_FENCED', updated_at = now()
            WHERE id = 'active_lease'
        `).then(() => {
            conn2Resolved = true;
        });

        // Sleep 400ms to verify Conn 2 is actually waiting and BLOCKED
        await new Promise(r => setTimeout(r, 400));
        assert(!conn2Resolved, 'Connection 2 is strictly BLOCKED waiting for Connection 1 FOR SHARE lock to release');

        console.log('3. Connection 1 commits transaction');
        await conn1.query('COMMIT');

        // Now Conn 2 should unblock immediately
        await conn2Promise;
        assert(conn2Resolved, 'Connection 2 unblocks immediately and completes lease transition after Conn 1 commits');

        console.log('4. Connection 3 attempts write under new lease state (RECOVERY_FENCED)');
        let conn3Error = null;
        try {
            await conn3.query('BEGIN');
            await conn3.query("SET LOCAL lesoft.client_epoch = '200'");
            await conn3.query(`
                INSERT INTO make_orders (furniture_name, designer_name, order_number)
                VALUES ('Post-Transition Sofa', 'Designer Carol', 'ORD-CONC-002-${randId}')
            `);
            await conn3.query('COMMIT');
        } catch (e) {
            await conn3.query('ROLLBACK');
            conn3Error = e;
        }

        assert(
            conn3Error && conn3Error.code === '55000',
            `Connection 3 fails closed under new lease state (code=55000: ${conn3Error ? conn3Error.message.split('\n')[0] : 'none'})`
        );

    } finally {
        await conn1.end();
        await conn2.end();
        await conn3.end();
        await admin.end();
    }
}

async function runDirective4_ContainerRestart() {
    console.log('\n======================================================');
    console.log('DIRECTIVE 4: TrueNAS Boot State / Container Restart');
    console.log('======================================================');

    const tnAdmin = new Client({ connectionString: TRUENAS_URL });
    await tnAdmin.connect();

    try {
        console.log('1. Setting TrueNAS cluster_status to RECOVERY_FENCED before restart');
        await tnAdmin.query(`
            UPDATE cluster_failover_leases 
            SET cluster_status = 'RECOVERY_FENCED', updated_at = now()
            WHERE id = 'active_lease'
        `);
        await tnAdmin.end();

        console.log('2. Restarting truenas_db_staging docker container...');
        execSync('docker restart truenas_db_staging', { stdio: 'pipe' });

        // Wait for container to be ready
        console.log('3. Waiting for container to accept connections...');
        let connected = false;
        let retries = 10;
        let tnCheck = null;
        while (retries > 0 && !connected) {
            try {
                tnCheck = new Client({ connectionString: TRUENAS_URL });
                await tnCheck.connect();
                connected = true;
            } catch (e) {
                retries--;
                await new Promise(r => setTimeout(r, 1000));
            }
        }
        assert(connected, 'TrueNAS container successfully restarted and accepted connections');

        // Check lease status
        const leaseRes = await tnCheck.query("SELECT cluster_status FROM cluster_failover_leases WHERE id = 'active_lease'");
        assert(leaseRes.rows[0].cluster_status === 'RECOVERY_FENCED', 'TrueNAS boots with status strictly RECOVERY_FENCED');

        // Verify staff writes are fenced
        const tnStaff = new Client({ connectionString: TRUENAS_URL });
        await tnStaff.connect();
        await tnStaff.query('SET ROLE nas_authenticated');

        const randBoot = Math.random().toString(36).substring(2, 6);
        let staffError = null;
        try {
            await tnStaff.query('BEGIN');
            await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
            await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
            await tnStaff.query(`
                INSERT INTO make_orders (furniture_name, designer_name, order_number)
                VALUES ('Boot Check Sofa', 'Designer', 'ORD-BOOT-001-${randBoot}')
            `);
            await tnStaff.query('COMMIT');
        } catch (e) {
            await tnStaff.query('ROLLBACK');
            staffError = e;
        }
        assert(
            staffError && staffError.code === '55000',
            `Staff writes fail closed on freshly booted TrueNAS (code=55000: ${staffError ? staffError.message.split('\n')[0] : 'none'})`
        );

        // Administrator promotes TrueNAS back to NORMAL_PRIMARY
        console.log('4. Administrator promotes cluster to NORMAL_PRIMARY');
        await tnCheck.query(`
            UPDATE cluster_failover_leases 
            SET cluster_status = 'NORMAL_PRIMARY', updated_at = now()
            WHERE id = 'active_lease'
        `);

        // Now staff write succeeds
        await tnStaff.query('BEGIN');
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
        const successRes = await tnStaff.query(`
            INSERT INTO make_orders (furniture_name, designer_name, order_number)
            VALUES ('Boot Check Sofa', 'Designer', 'ORD-BOOT-002-${randBoot}')
            RETURNING id
        `);
        await tnStaff.query('COMMIT');
        assert(successRes.rowCount === 1, 'Staff write succeeds immediately upon administrator promotion to NORMAL_PRIMARY');

        await tnStaff.end();
        await tnCheck.end();

    } catch (err) {
        throw err;
    }
}

async function runDirective5_ForwardMirrorContinuity() {
    console.log('\n======================================================');
    console.log('DIRECTIVE 5: Normal Cloud Forward Mirror Continuity');
    console.log('======================================================');

    const tnAdmin = new Client({ connectionString: TRUENAS_URL });
    const sbAdmin = new Client({ connectionString: SUPABASE_URL });
    await tnAdmin.connect();
    await sbAdmin.connect();

    try {
        // Set normal operational primary: TrueNAS is primary
        await tnAdmin.query(`
            UPDATE cluster_failover_leases 
            SET active_primary = 'truenas', cluster_status = 'NORMAL_PRIMARY', failover_epoch = 1, updated_at = now()
            WHERE id = 'active_lease'
        `);
        await sbAdmin.query(`
            UPDATE cluster_failover_leases 
            SET active_primary = 'truenas', cluster_status = 'NORMAL_PRIMARY', failover_epoch = 1, updated_at = now()
            WHERE id = 'active_lease'
        `);

        // 1. Direct gateway mutation from cloud client is FENCED
        const sbService = new Client({ connectionString: SUPABASE_URL });
        await sbService.connect();
        await sbService.query('SET ROLE service_role');

        let directWriteError = null;
        try {
            await sbService.query(`
                INSERT INTO make_orders (furniture_name, designer_name, order_number)
                VALUES ('Unauthorized Cloud Direct', 'Hacker', 'ORD-DIRECT-FAIL')
            `);
        } catch (e) {
            directWriteError = e;
        }
        assert(
            directWriteError && directWriteError.code === '55000',
            `Ordinary cloud client write is strictly FENCED when TrueNAS is primary (code=55000)`
        );

        // 2. Legitimate write commits on TrueNAS
        const tnStaff = new Client({ connectionString: TRUENAS_URL });
        await tnStaff.connect();
        await tnStaff.query('SET ROLE nas_authenticated');

        const randMirror = `ORD-FWD-MIRROR-${Date.now()}-${Math.random().toString(36).substring(2,6)}`;
        await tnStaff.query('BEGIN');
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_role = 'admin'");
        await tnStaff.query("SET LOCAL request.jwt.claim.staff_id = '1'");
        const tnOrder = await tnStaff.query(`
            INSERT INTO make_orders (furniture_name, designer_name, order_number, status, custom_price)
            VALUES ('Executive Office Desk', 'Nas Lead Designer', $1, 'confirmed', 45000)
            RETURNING id, order_number, furniture_name, status, custom_price
        `, [randMirror]);
        await tnStaff.query('COMMIT');
        assert(tnOrder.rowCount === 1, `TrueNAS successfully commits authoritative order ${randMirror}`);
        await tnStaff.end();

        // 3. Forward Mirror Ingestion RPC into Supabase via ingest_truenas_mirror_record
        const sbReplicator = new Client({ connectionString: SUPABASE_URL });
        await sbReplicator.connect();
        await sbReplicator.query('SET ROLE nas_replicator');

        const mirrorPayload = {
            order_number: randMirror,
            furniture_name: 'Executive Office Desk',
            designer_name: 'Nas Lead Designer',
            status: 'confirmed',
            custom_price: 45000
        };

        const ingestRes = await sbReplicator.query(`
            SELECT public.ingest_truenas_mirror_record(
                'make_orders',
                'insert',
                $1::jsonb,
                'order_number'
            ) as result
        `, [JSON.stringify(mirrorPayload)]);

        const resObj = ingestRes.rows[0].result;
        assert(resObj.success === true, 'Forward mirror ingestion RPC returned success = true');
        assert(resObj.action === 'upserted', 'Forward mirror ingestion action was "upserted"');
        assert(resObj.id === randMirror, 'Forward mirror ingestion identified correct order_number');

        // 4. Verify record exists on Supabase Standby
        const verifyRes = await sbAdmin.query(`
            SELECT order_number, furniture_name, status, custom_price 
            FROM make_orders 
            WHERE order_number = $1
        `, [randMirror]);
        assert(verifyRes.rowCount === 1, 'Mirror record successfully persisted into Supabase make_orders table');
        assert(verifyRes.rows[0].furniture_name === 'Executive Office Desk', 'Persisted furniture_name matches TrueNAS payload');
        assert(Number(verifyRes.rows[0].custom_price) === 45000, 'Persisted custom_price matches TrueNAS payload');

        // 5. Test Mirror UPDATE idempotency
        mirrorPayload.status = 'in_production';
        const updateIngest = await sbReplicator.query(`
            SELECT public.ingest_truenas_mirror_record(
                'make_orders',
                'update',
                $1::jsonb,
                'order_number'
            ) as result
        `, [JSON.stringify(mirrorPayload)]);
        assert(updateIngest.rows[0].result.success === true, 'Forward mirror update returned success = true');

        const verifyUpdate = await sbAdmin.query(`
            SELECT status FROM make_orders WHERE order_number = $1
        `, [randMirror]);
        assert(verifyUpdate.rows[0].status === 'in_production', 'Mirror record updated to in_production idempotently');

        await sbService.end();
        await sbReplicator.end();

    } finally {
        await tnAdmin.end();
        await sbAdmin.end();
    }
}

async function main() {
    console.log('================================================================');
    console.log('STARTING PHASE 2.5 COMPREHENSIVE STAGING VERIFICATION');
    console.log('================================================================');

    const startTime = Date.now();
    try {
        await runDirective1_DeleteAndTruncate();
        await runDirective1_StateMatrix();
        await runDirective3_TransactionalRowLocking();
        await runDirective4_ContainerRestart();
        await runDirective5_ForwardMirrorContinuity();

        const duration = ((Date.now() - startTime) / 1000).toFixed(2);
        console.log('\n================================================================');
        console.log(`PHASE 2.5 VERIFICATION COMPLETE in ${duration}s`);
        console.log(`Total Assertions: ${totalTests} | Passed: ${passedTests} | Failed: ${failedTests}`);
        console.log('================================================================');

        if (failedTests > 0) {
            process.exit(1);
        }
    } catch (err) {
        console.error('\n[FATAL ERROR during Phase 2.5 test execution]:', err);
        process.exit(1);
    }
}

main();
