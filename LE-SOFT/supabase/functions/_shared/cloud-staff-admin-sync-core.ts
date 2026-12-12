import crypto from 'node:crypto';

export type CloudSyncAction =
  | 'create_user'
  | 'update_user'
  | 'change_password'
  | 'reset_password'
  | 'delete_user'
  | 'upsert_user_group'
  | 'delete_user_group'
  | 'provision_cloud_auth'
  | 'mirror_entity_batch';

export interface CloudSyncCaller {
  kind: 'service' | 'admin_user';
  actorUsername: string;
  actorRole: string;
  actorAuthId?: string;
}

export interface CloudSyncAuthAdmin {
  createUser(params: {
    email: string;
    password: string;
    email_confirm: boolean;
    app_metadata: Record<string, unknown>;
    user_metadata?: Record<string, unknown>;
  }): Promise<{ data: { user: { id: string; email?: string | null } | null }; error: { message: string; status?: number } | null }>;
  updateUserById(
    uid: string,
    attributes: {
      email?: string;
      password?: string;
      ban_duration?: string;
      app_metadata?: Record<string, unknown>;
      user_metadata?: Record<string, unknown>;
    }
  ): Promise<{ data: { user: { id: string; email?: string | null } | null }; error: { message: string; status?: number } | null }>;
  deleteUser(uid: string): Promise<{ data: unknown; error: { message: string; status?: number } | null }>;
  listUsers(params: { page: number; perPage: number }): Promise<{
    data: { users: Array<{ id: string; email?: string | null; app_metadata?: Record<string, unknown> }> };
    error: { message: string } | null;
  }>;
  generateLink?(params: { type: 'recovery' | 'invite'; email: string }): Promise<{
    data: { user?: { id: string } | null } | null;
    error: { message: string } | null;
  }>;
}

export interface CloudSyncDbAdapter {
  findUserProfile(criteria: { truenasUserId?: number; authId?: string; username?: string; email?: string }): Promise<Record<string, any> | null>;
  upsertUserProfile(profile: Record<string, any>): Promise<Record<string, any>>;
  deleteUserProfile(criteria: { truenasUserId?: number; authId?: string; username?: string }): Promise<{ deleted: boolean }>;
  upsertUserGroup(group: Record<string, any>): Promise<Record<string, any>>;
  deleteUserGroup(criteria: { groupId?: number; name?: string }): Promise<{ deleted: boolean }>;
  upsertBusinessEntity(table: string, row: Record<string, any>, conflictColumn: string): Promise<{ row: Record<string, any>; conflictResolved: boolean }>;
  recordConflict?(entry: {
    workstation_id: string;
    entity_type: string;
    entity_pk: string;
    conflict_kind: 'deterministic_merge' | 'duplicate_natural_key';
    client_payload_json: Record<string, unknown>;
    server_payload_json?: Record<string, unknown>;
    resolution_action: string;
  }): Promise<void>;
  getIdempotency?(key: string): Promise<{ statusCode: number; body: Record<string, unknown> } | null>;
  saveIdempotency?(key: string, action: string, statusCode: number, body: Record<string, unknown>): Promise<void>;
}

export interface CloudSyncRuntimeDeps {
  getAuthUserFromJwt(jwt: string): Promise<{ id: string; email?: string | null } | null>;
  internalSyncSecret?: string | null;
  authAdmin: CloudSyncAuthAdmin;
  db: CloudSyncDbAdapter;
  randomPasswordFactory?: () => string;
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-idempotency-key, x-sync-service-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'Vary': 'Authorization',
};

const ALLOWED_MIRROR_TABLES = new Set([
  'make_products',
  'make_product_categories',
  'make_product_specifications',
  'make_product_sizes',
  'make_product_colors',
  'make_orders',
  'make_order_items',
  'make_order_payments',
  'make_order_updates',
  'billing_customers',
]);

const NATURAL_CONFLICT_KEYS: Record<string, string> = {
  make_products: 'product_code',
  make_product_categories: 'code',
  make_orders: 'order_number',
  billing_customers: 'phone',
};

export function timingSafeSecretMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided || '', 'utf8');
  const b = Buffer.from(expected || '', 'utf8');
  if (!a.length || !b.length) return false;
  const maxLen = Math.max(a.length, b.length);
  const pa = Buffer.alloc(maxLen);
  const pb = Buffer.alloc(maxLen);
  a.copy(pa);
  b.copy(pb);
  return crypto.timingSafeEqual(pa, pb) && a.length === b.length;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: CORS_HEADERS });
}

function defaultRandomSecret(): string {
  return crypto.randomBytes(24).toString('base64url');
}

function normalizeEmail(username: string, rawEmail?: string | null): string {
  const trimmed = String(rawEmail || '').trim().toLowerCase();
  if (trimmed && trimmed.includes('@')) return trimmed;
  const cleanUser = String(username || '').trim().toLowerCase();
  if (!cleanUser) return '';
  return cleanUser.includes('@') ? cleanUser : `${cleanUser}@lesoft.local`;
}

function preserveNullableNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sanitizeNullablePriceFields(table: string, row: Record<string, any>): Record<string, any> {
  const copy = { ...row };
  delete copy.password_hash;
  if (table === 'make_orders') {
    for (const key of ['total_price', 'sale_price', 'cost_price', 'final_price']) {
      if (key in copy) copy[key] = preserveNullableNumber(copy[key]);
    }
  } else if (table === 'make_products' || table === 'make_order_items') {
    for (const key of ['cost_price', 'sale_price', 'item_cost_price', 'item_sale_price', 'final_item_price']) {
      if (key in copy) copy[key] = preserveNullableNumber(copy[key]);
    }
  }
  return copy;
}

async function resolveCaller(request: Request, deps: CloudSyncRuntimeDeps): Promise<CloudSyncCaller | null> {
  const internalSecret = String(deps.internalSyncSecret || '').trim();
  const serviceTokenHeader = String(request.headers.get('x-sync-service-token') || '').trim();
  const authHeader = String(request.headers.get('authorization') || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  if (internalSecret && serviceTokenHeader && timingSafeSecretMatch(serviceTokenHeader, internalSecret)) {
    return {
      kind: 'service',
      actorUsername: 'truenas_cloud_sync_daemon',
      actorRole: 'superadmin',
    };
  }

  if (!bearer) return null;
  const authUser = await deps.getAuthUserFromJwt(bearer);
  if (!authUser) return null;

  const profile = await deps.db.findUserProfile({ authId: authUser.id });
  if (!profile) return null;
  const isActive = profile.is_active === true || profile.is_active === 1 || profile.is_active === '1';
  if (!isActive) return null;
  const role = String(profile.role || '').toLowerCase();

  return {
    kind: 'admin_user',
    actorUsername: String(profile.username || authUser.id),
    actorRole: role,
    actorAuthId: authUser.id,
  };
}

async function findAuthUserIdByEmail(authAdmin: CloudSyncAuthAdmin, email: string): Promise<string | null> {
  const needle = email.trim().toLowerCase();
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await authAdmin.listUsers({ page, perPage: 200 });
    if (error || !data?.users?.length) break;
    const match = data.users.find((u) => String(u.email || '').trim().toLowerCase() === needle);
    if (match) return match.id;
    if (data.users.length < 200) break;
  }
  return null;
}

async function ensureCloudAuthUser(
  deps: CloudSyncRuntimeDeps,
  opts: {
    email: string;
    password?: string;
    role: string;
    username: string;
    truenasUserId?: number;
    existingAuthId?: string | null;
    isActive: boolean;
  }
): Promise<{ authId: string; provisioned: boolean; reusedExisting: boolean }> {
  const passwordToUse =
    typeof opts.password === 'string' && opts.password.length >= 8
      ? opts.password
      : (deps.randomPasswordFactory ? deps.randomPasswordFactory() : defaultRandomSecret());

  if (opts.existingAuthId) {
    const upd = await deps.authAdmin.updateUserById(opts.existingAuthId, {
      email: opts.email,
      ...(opts.password ? { password: passwordToUse } : {}),
      ban_duration: opts.isActive ? 'none' : '876000h',
      app_metadata: {
        role: opts.role,
        username: opts.username,
        ...(opts.truenasUserId ? { truenas_user_id: opts.truenasUserId } : {}),
      },
    });
    if (!upd.error && upd.data?.user?.id) {
      return { authId: upd.data.user.id, provisioned: false, reusedExisting: true };
    }
  }

  const created = await deps.authAdmin.createUser({
    email: opts.email,
    password: passwordToUse,
    email_confirm: true,
    app_metadata: {
      role: opts.role,
      username: opts.username,
      ...(opts.truenasUserId ? { truenas_user_id: opts.truenasUserId } : {}),
    },
  });

  if (!created.error && created.data?.user?.id) {
    if (!opts.isActive) {
      await deps.authAdmin.updateUserById(created.data.user.id, { ban_duration: '876000h' });
    }
    return { authId: created.data.user.id, provisioned: true, reusedExisting: false };
  }

  const msg = String(created.error?.message || '');
  if (/already\s*(been)?\s*registered|already\s*exists|duplicate/i.test(msg)) {
    const matchedId = await findAuthUserIdByEmail(deps.authAdmin, opts.email);
    if (matchedId) {
      await deps.authAdmin.updateUserById(matchedId, {
        ...(opts.password ? { password: passwordToUse } : {}),
        ban_duration: opts.isActive ? 'none' : '876000h',
        app_metadata: {
          role: opts.role,
          username: opts.username,
          ...(opts.truenasUserId ? { truenas_user_id: opts.truenasUserId } : {}),
        },
      });
      return { authId: matchedId, provisioned: false, reusedExisting: true };
    }
  }

  throw new Error(msg || 'Failed to provision Supabase Cloud Auth identity.');
}

export function createCloudStaffSyncHandler(deps: CloudSyncRuntimeDeps) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
    if (request.method !== 'POST') return jsonResponse({ error: { code: 'METHOD_NOT_ALLOWED', message: 'POST required.' } }, 405);

    const caller = await resolveCaller(request, deps);
    if (!caller) {
      return jsonResponse({ error: { code: 'UNAUTHORIZED', message: 'Valid server replication secret or authenticated admin session required.' } }, 401);
    }
    if (caller.kind === 'admin_user' && !['admin', 'superadmin'].includes(caller.actorRole)) {
      return jsonResponse({ error: { code: 'FORBIDDEN', message: 'Only administrators may invoke Cloud staff sync.' } }, 403);
    }

    let payload: any;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse({ error: { code: 'INVALID_JSON', message: 'Request body must be valid JSON.' } }, 400);
    }

    const action = String(payload?.action || '').trim() as CloudSyncAction;
    if (!action) {
      return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Missing sync action.' } }, 400);
    }

    const idempotencyKey = String(request.headers.get('x-idempotency-key') || payload?.idempotency_key || '').trim();
    if (idempotencyKey && deps.db.getIdempotency) {
      const cached = await deps.db.getIdempotency(idempotencyKey);
      if (cached) {
        return jsonResponse({ ...cached.body, replayed: true }, cached.statusCode);
      }
    }

    const finish = async (statusCode: number, body: Record<string, unknown>): Promise<Response> => {
      if (idempotencyKey && statusCode >= 200 && statusCode < 300 && deps.db.saveIdempotency) {
        await deps.db.saveIdempotency(idempotencyKey, action, statusCode, body);
      }
      return jsonResponse(body, statusCode);
    };

    try {
      if (action === 'create_user' || action === 'provision_cloud_auth') {
        const user = payload?.user || {};
        const username = String(user.username || '').trim();
        const role = String(user.role || 'operator').trim().toLowerCase();
        const email = normalizeEmail(username, user.email);
        const isActive = user.is_active === undefined ? true : Boolean(Number(user.is_active) || user.is_active === true);
        if (!username || !email) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'Username and email are required.' } });
        }
        if (role === 'superadmin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators can provision superadmin accounts.' } });
        }
        if (payload.password !== undefined && String(payload.password).length < 8) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'Password must contain at least 8 characters.' } });
        }

        const existingProfile = await deps.db.findUserProfile({
          truenasUserId: user.id ? Number(user.id) : undefined,
          username,
          email,
        });

        const authRes = await ensureCloudAuthUser(deps, {
          email,
          password: typeof payload.password === 'string' ? payload.password : undefined,
          role,
          username,
          truenasUserId: user.id ? Number(user.id) : undefined,
          existingAuthId: existingProfile?.auth_id || user.auth_id || null,
          isActive,
        });

        if (existingProfile && deps.db.recordConflict && existingProfile.username !== username) {
          await deps.db.recordConflict({
            workstation_id: caller.actorUsername,
            entity_type: 'users',
            entity_pk: String(existingProfile.id || username),
            conflict_kind: 'duplicate_natural_key',
            client_payload_json: { username, email, role },
            server_payload_json: { id: existingProfile.id, username: existingProfile.username, auth_id: existingProfile.auth_id },
            resolution_action: 'linked_existing_cloud_user',
          });
        }

        const saved = await deps.db.upsertUserProfile({
          username,
          full_name: String(user.full_name || username).trim(),
          role,
          group_id: user.group_id ?? null,
          email,
          phone: user.phone ?? '',
          is_active: isActive ? 1 : 0,
          auth_id: authRes.authId,
          password_hash: 'managed_by_supabase_auth',
          ...(user.force_logout_at ? { force_logout_at: user.force_logout_at } : {}),
        });

        return finish(200, {
          success: true,
          action,
          authId: authRes.authId,
          authProvisioned: authRes.provisioned,
          conflictResolved: authRes.reusedExisting || Boolean(existingProfile),
          user: {
            id: saved.id ?? null,
            username: saved.username,
            role: saved.role,
            email: saved.email,
            is_active: saved.is_active,
            auth_id: authRes.authId,
          },
        });
      }

      if (action === 'update_user') {
        const user = payload?.user || {};
        const existing = await deps.db.findUserProfile({
          truenasUserId: user.id ? Number(user.id) : undefined,
          authId: user.auth_id || undefined,
          username: user.username || undefined,
        });
        if (!existing) {
          // Idempotent daemon reconciliation: if TrueNAS has an existing row missing from Cloud, provision/upsert it cleanly.
          if (caller.kind === 'service' && user.username) {
            const username = String(user.username).trim();
            const role = String(user.role || 'operator').trim().toLowerCase();
            const email = normalizeEmail(username, user.email);
            const isActive = user.is_active === undefined ? true : Boolean(Number(user.is_active) || user.is_active === true);
            const ensured = await ensureCloudAuthUser(deps, {
              email,
              role,
              username,
              truenasUserId: user.id ? Number(user.id) : undefined,
              existingAuthId: user.auth_id || null,
              isActive,
            });
            const saved = await deps.db.upsertUserProfile({
              username,
              full_name: String(user.full_name || username).trim(),
              role,
              group_id: user.group_id ?? null,
              email,
              phone: user.phone ?? '',
              is_active: isActive ? 1 : 0,
              auth_id: ensured.authId,
              password_hash: 'managed_by_supabase_auth',
            });
            return finish(200, {
              success: true,
              action,
              authId: ensured.authId,
              authProvisioned: ensured.provisioned,
              user: { id: saved.id ?? null, username: saved.username, role: saved.role, is_active: saved.is_active, auth_id: ensured.authId },
            });
          }
          return finish(404, { error: { code: 'NOT_FOUND', message: 'Target user not found in Supabase Cloud.' } });
        }
        if (String(existing.role || '').toLowerCase() === 'superadmin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators may modify a Super Admin.' } });
        }
        if (String(user.role || '').toLowerCase() === 'superadmin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators may assign superadmin role.' } });
        }

        const nextIsActive = user.is_active === undefined
          ? (existing.is_active === true || existing.is_active === 1 || existing.is_active === '1')
          : Boolean(Number(user.is_active) || user.is_active === true);
        const nextEmail = normalizeEmail(existing.username, user.email !== undefined ? user.email : existing.email);
        const nextRole = String(user.role || existing.role || 'operator').toLowerCase();

        let authId = existing.auth_id || user.auth_id || null;
        if (authId) {
          const upd = await deps.authAdmin.updateUserById(authId, {
            email: nextEmail,
            ban_duration: nextIsActive ? 'none' : '876000h',
            app_metadata: { role: nextRole, username: existing.username },
          });
          if (upd.error) {
            return finish(502, { error: { code: 'AUTH_UPDATE_FAILED', message: upd.error.message } });
          }
        } else {
          const ensured = await ensureCloudAuthUser(deps, {
            email: nextEmail,
            role: nextRole,
            username: existing.username,
            truenasUserId: user.id ? Number(user.id) : undefined,
            isActive: nextIsActive,
          });
          authId = ensured.authId;
        }

        const saved = await deps.db.upsertUserProfile({
          ...existing,
          full_name: user.full_name !== undefined ? String(user.full_name).trim() : existing.full_name,
          role: nextRole,
          group_id: user.group_id !== undefined ? user.group_id : existing.group_id,
          email: nextEmail,
          phone: user.phone !== undefined ? user.phone : existing.phone,
          is_active: nextIsActive ? 1 : 0,
          auth_id: authId,
          password_hash: 'managed_by_supabase_auth',
          ...(user.force_logout_at ? { force_logout_at: user.force_logout_at } : {}),
        });

        return finish(200, {
          success: true,
          action,
          authId,
          user: { id: saved.id ?? existing.id, username: saved.username, role: saved.role, is_active: saved.is_active, auth_id: authId },
        });
      }

      if (action === 'change_password' || action === 'reset_password') {
        const target = payload?.user || {};
        const existing = await deps.db.findUserProfile({
          truenasUserId: target.id ? Number(target.id) : undefined,
          authId: target.auth_id || undefined,
          username: target.username || undefined,
          email: target.email || undefined,
        });
        if (!existing) {
          return finish(404, { error: { code: 'NOT_FOUND', message: 'Target user not found in Supabase Cloud.' } });
        }
        if (String(existing.role || '').toLowerCase() === 'superadmin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators may reset a Super Admin password.' } });
        }

        const email = normalizeEmail(existing.username, target.email || existing.email);
        const newPassword = typeof payload?.new_password === 'string' ? payload.new_password : '';
        if (action === 'change_password' && newPassword.length < 8) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'New password must be at least 8 characters.' } });
        }

        let authId = existing.auth_id || null;
        if (!authId) {
          const created = await ensureCloudAuthUser(deps, {
            email,
            password: newPassword || undefined,
            role: String(existing.role || 'operator').toLowerCase(),
            username: existing.username,
            truenasUserId: target.id ? Number(target.id) : undefined,
            isActive: existing.is_active === true || existing.is_active === 1 || existing.is_active === '1',
          });
          authId = created.authId;
          await deps.db.upsertUserProfile({ ...existing, auth_id: authId, password_hash: 'managed_by_supabase_auth' });
        } else if (newPassword) {
          const upd = await deps.authAdmin.updateUserById(authId, { password: newPassword });
          if (upd.error) {
            return finish(502, { error: { code: 'AUTH_PASSWORD_UPDATE_FAILED', message: upd.error.message } });
          }
        }

        let recoveryLinkGenerated = false;
        if (action === 'reset_password' && !newPassword && deps.authAdmin.generateLink) {
          const linkRes = await deps.authAdmin.generateLink({ type: 'recovery', email });
          if (linkRes.error) {
            return finish(502, { error: { code: 'AUTH_RECOVERY_FAILED', message: linkRes.error.message } });
          }
          recoveryLinkGenerated = true;
        }

        const forceLogoutAt = payload?.revoke_sessions ? new Date().toISOString() : existing.force_logout_at;
        if (payload?.revoke_sessions) {
          await deps.db.upsertUserProfile({
            ...existing,
            auth_id: authId,
            force_logout_at: forceLogoutAt,
            password_hash: 'managed_by_supabase_auth',
          });
        }

        return finish(200, {
          success: true,
          action,
          authId,
          passwordUpdated: Boolean(newPassword),
          recoveryLinkGenerated,
          sessionsRevoked: Boolean(payload?.revoke_sessions),
        });
      }

      if (action === 'delete_user') {
        const target = payload?.user || {};
        const existing = await deps.db.findUserProfile({
          truenasUserId: target.id ? Number(target.id) : undefined,
          authId: target.auth_id || undefined,
          username: target.username || undefined,
        });
        if (!existing) {
          return finish(200, { success: true, action, deleted: false, alreadyAbsent: true });
        }
        if (String(existing.role || '').toLowerCase() === 'superadmin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators may delete a Super Admin.' } });
        }
        if (caller.actorAuthId && existing.auth_id && caller.actorAuthId === existing.auth_id) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'Cannot delete your own active account.' } });
        }

        await deps.db.deleteUserProfile({
          truenasUserId: target.id ? Number(target.id) : undefined,
          authId: existing.auth_id || undefined,
          username: existing.username,
        });
        if (existing.auth_id) {
          const delRes = await deps.authAdmin.deleteUser(existing.auth_id);
          if (delRes.error && delRes.error.status !== 404 && !/not\s*found/i.test(delRes.error.message)) {
            return finish(502, { error: { code: 'AUTH_DELETE_FAILED', message: delRes.error.message } });
          }
        }
        return finish(200, { success: true, action, deleted: true, username: existing.username });
      }

      if (action === 'upsert_user_group') {
        const group = payload?.group || {};
        const name = String(group.name || '').trim();
        if (!name) return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'Group name is required.' } });
        if (name.toLowerCase() === 'super admin' && caller.actorRole !== 'superadmin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Only Super Administrators may create or modify the Super Admin group.' } });
        }
        const saved = await deps.db.upsertUserGroup({
          ...(group.id ? { id: Number(group.id) } : {}),
          name,
          description: String(group.description || ''),
          permissions: group.permissions && typeof group.permissions === 'object' ? group.permissions : {},
          is_active: group.is_active === undefined ? true : Boolean(group.is_active),
        });
        return finish(200, { success: true, action, group: saved });
      }

      if (action === 'delete_user_group') {
        const group = payload?.group || {};
        if (String(group.name || '').trim().toLowerCase() === 'super admin') {
          return finish(403, { error: { code: 'FORBIDDEN', message: 'Cannot delete built-in Super Admin group.' } });
        }
        const del = await deps.db.deleteUserGroup({
          groupId: group.id ? Number(group.id) : undefined,
          name: group.name ? String(group.name).trim() : undefined,
        });
        return finish(200, { success: true, action, deleted: del.deleted });
      }

      if (action === 'mirror_entity_batch') {
        const table = String(payload?.table || '').trim();
        const rows = Array.isArray(payload?.rows) ? payload.rows : [];
        if (!ALLOWED_MIRROR_TABLES.has(table)) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: `Unsupported mirror table: ${table}` } });
        }
        if (rows.length > 100) {
          return finish(400, { error: { code: 'VALIDATION_ERROR', message: 'Mirror batch cannot exceed 100 rows.' } });
        }
        const conflictCol = NATURAL_CONFLICT_KEYS[table] || 'id';
        let syncedCount = 0;
        let conflictsResolved = 0;
        for (const rawRow of rows) {
          if (!rawRow || typeof rawRow !== 'object') continue;
          const sanitized = sanitizeNullablePriceFields(table, rawRow);
          const res = await deps.db.upsertBusinessEntity(table, sanitized, conflictCol);
          syncedCount++;
          if (res.conflictResolved) {
            conflictsResolved++;
            if (deps.db.recordConflict) {
              await deps.db.recordConflict({
                workstation_id: caller.actorUsername,
                entity_type: table,
                entity_pk: String(sanitized[conflictCol] ?? sanitized.id ?? 'unknown'),
                conflict_kind: 'deterministic_merge',
                client_payload_json: sanitized,
                server_payload_json: res.row,
                resolution_action: 'truenas_authoritative_merge',
              });
            }
          }
        }
        return finish(200, { success: true, action, table, syncedCount, conflictsResolved });
      }

      return finish(400, { error: { code: 'VALIDATION_ERROR', message: `Unsupported sync action: ${action}` } });
    } catch (error: any) {
      return jsonResponse({
        error: {
          code: 'SYNC_OPERATION_FAILED',
          message: error?.message || 'Cloud sync operation failed.',
        },
      }, 500);
    }
  };
}
