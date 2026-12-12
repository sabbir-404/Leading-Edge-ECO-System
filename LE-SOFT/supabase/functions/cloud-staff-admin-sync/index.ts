import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  createCloudStaffSyncHandler,
  type CloudSyncDbAdapter,
} from '../_shared/cloud-staff-admin-sync-core.ts';

function envFromDeno(name: string): string | null {
  const val = Deno.env.get(name);
  return val && val.trim() ? val.trim() : null;
}

function buildSupabaseAdapter(url: string, publicKey: string, serviceKey: string) {
  const authClient = createClient(url, publicKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const adminClient = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

  const db: CloudSyncDbAdapter = {
    async findUserProfile(criteria) {
      if (criteria.authId) {
        const { data } = await adminClient.from('users').select('*').eq('auth_id', criteria.authId).maybeSingle();
        if (data) return data;
      }
      if (criteria.username) {
        const { data } = await adminClient.from('users').select('*').eq('username', criteria.username).maybeSingle();
        if (data) return data;
      }
      if (criteria.email) {
        const { data } = await adminClient.from('users').select('*').eq('email', criteria.email).maybeSingle();
        if (data) return data;
      }
      return null;
    },

    async upsertUserProfile(profile) {
      const existing = await db.findUserProfile({
        authId: profile.auth_id,
        username: profile.username,
        email: profile.email,
      });
      if (existing) {
        const { data, error } = await adminClient
          .from('users')
          .update(profile)
          .eq('id', existing.id)
          .select('*')
          .single();
        if (error) throw new Error(error.message);
        return data;
      }
      const { data, error } = await adminClient.from('users').insert(profile).select('*').single();
      if (error) throw new Error(error.message);
      return data;
    },

    async deleteUserProfile(criteria) {
      const existing = await db.findUserProfile(criteria);
      if (!existing) return { deleted: false };
      const { error } = await adminClient.from('users').delete().eq('id', existing.id);
      if (error) throw new Error(error.message);
      return { deleted: true };
    },

    async upsertUserGroup(group) {
      const { data: existing } = await adminClient
        .from('user_groups')
        .select('*')
        .eq('name', group.name)
        .maybeSingle();
      if (existing) {
        const { data, error } = await adminClient
          .from('user_groups')
          .update({
            description: group.description,
            permissions: group.permissions,
            is_active: group.is_active,
          })
          .eq('id', existing.id)
          .select('*')
          .single();
        if (error) throw new Error(error.message);
        return data;
      }
      const { data, error } = await adminClient
        .from('user_groups')
        .insert({
          name: group.name,
          description: group.description,
          permissions: group.permissions,
          is_active: group.is_active,
        })
        .select('*')
        .single();
      if (error) throw new Error(error.message);
      return data;
    },

    async deleteUserGroup(criteria) {
      if (criteria.name) {
        const { error } = await adminClient.from('user_groups').delete().eq('name', criteria.name);
        if (error) throw new Error(error.message);
        return { deleted: true };
      }
      if (criteria.groupId) {
        const { error } = await adminClient.from('user_groups').delete().eq('id', criteria.groupId);
        if (error) throw new Error(error.message);
        return { deleted: true };
      }
      return { deleted: false };
    },

    async upsertBusinessEntity(table, row, conflictColumn) {
      const naturalVal = row[conflictColumn];
      const existingQuery = naturalVal !== undefined && naturalVal !== null
        ? await adminClient.from(table).select('*').eq(conflictColumn, naturalVal).maybeSingle()
        : { data: null };
      const payload = { ...row };
      delete payload.id;
      if (existingQuery.data) {
        const { data, error } = await adminClient
          .from(table)
          .update(payload)
          .eq('id', existingQuery.data.id)
          .select('*')
          .single();
        if (error) throw new Error(error.message);
        return { row: data, conflictResolved: true };
      }
      const { data, error } = await adminClient.from(table).insert(payload).select('*').single();
      if (error) throw new Error(error.message);
      return { row: data, conflictResolved: false };
    },

    async recordConflict(entry) {
      await adminClient.from('sync_conflict_logs').insert(entry).then(() => undefined, () => undefined);
    },

    async getIdempotency(key) {
      const { data } = await adminClient
        .from('erp_api_idempotency')
        .select('status, response_code, response_body, expires_at')
        .eq('idempotency_key', key)
        .maybeSingle();
      if (!data || data.status !== 'COMPLETED' || !data.response_body) return null;
      if (data.expires_at && new Date(data.expires_at).getTime() <= Date.now()) return null;
      return { statusCode: Number(data.response_code || 200), body: data.response_body as Record<string, unknown> };
    },

    async saveIdempotency(key, action, statusCode, body) {
      const hashHex = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(body))))
      )
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      await adminClient.from('erp_api_idempotency').upsert(
        {
          idempotency_key: key,
          route: `cloud-staff-admin-sync:${action}`,
          method: 'POST',
          workstation_id: 'edge_sync',
          payload_sha256: hashHex,
          status: 'COMPLETED',
          response_code: statusCode,
          response_body: body,
          expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        },
        { onConflict: 'idempotency_key' }
      );
    },
  };

  return {
    getAuthUserFromJwt: async (jwt: string) => {
      const { data, error } = await authClient.auth.getUser(jwt);
      if (error || !data?.user) return null;
      return { id: data.user.id, email: data.user.email };
    },
    internalSyncSecret: envFromDeno('CLOUD_SYNC_INTERNAL_SECRET'),
    authAdmin: adminClient.auth.admin,
    db,
  };
}

Deno.serve(async (request: Request) => {
  const url = envFromDeno('SUPABASE_URL');
  const serviceKey = envFromDeno('SUPABASE_SERVICE_ROLE_KEY') || envFromDeno('SUPABASE_SECRET_KEY');
  const publicKey = envFromDeno('SUPABASE_ANON_KEY') || envFromDeno('SUPABASE_PUBLISHABLE_KEY');
  if (!url || !serviceKey || !publicKey) {
    return new Response(
      JSON.stringify({ error: { code: 'GATEWAY_UNAVAILABLE', message: 'Cloud auth sync environment is incomplete.' } }),
      { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8' } }
    );
  }
  const handler = createCloudStaffSyncHandler(buildSupabaseAdapter(url, publicKey, serviceKey));
  return await handler(request);
});
