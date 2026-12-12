/**
 * database.ts — TrueNAS PostgreSQL / PostgREST primary database layer
 *
 * TrueNAS PostgreSQL (via PostgREST) is the sole operational source of truth.
 * Offline reads/queues are staged locally in encrypted SQLite.
 */

import supabase, { getDbClients } from './supabase';

// Re-export supabase (TrueNAS FailoverQueryProxy) as the default db interface
export { supabase as default };

export const initDB = async (): Promise<void> => {
    const { nas } = getDbClients();
    if (!nas) {
        console.info('[DATABASE] NAS PostgREST client not configured yet; startup probe deferred until setup/sign-in.');
        return;
    }

    try {
        const { error } = await nas.from('companies').select('id').limit(1);
        if (error) {
            console.warn('[DATABASE] ⚠️  NAS PostgREST probe deferred or offline:', error.message);
        } else {
            console.log('[DATABASE] ✅ TrueNAS PostgreSQL / PostgREST connected');
        }
    } catch (err: any) {
        console.warn('[DATABASE] ⚠️  TrueNAS PostgREST probe failed (offline):', err?.message || err);
    }
};
