import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DatabaseFailoverEngine } from '../../electron/services/DatabaseFailoverEngine';
import fs from 'fs';
import path from 'path';

// Mock electron
vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => path.join(process.cwd(), 'tests', 'fixtures', 'temp_userdata'))
  },
  BrowserWindow: {
    getAllWindows: vi.fn(() => [])
  }
}));

describe('DatabaseFailoverEngine — Dual Database Architecture & Reliability', () => {
  let engine: DatabaseFailoverEngine;
  let mockNasClient: any;
  let mockSupabaseClient: any;
  let mockSupabaseAdmin: any;

  const tempUserDir = path.join(process.cwd(), 'tests', 'fixtures', 'temp_userdata');
  const journalPath = path.join(tempUserDir, 'fallback_write_journal.json');
  const mirrorJournalPath = path.join(tempUserDir, 'cloud_mirror_retry_journal.json');
  const freshnessPath = path.join(tempUserDir, 'fallback_freshness.json');

  const cleanTempFiles = () => {
    try {
      if (fs.existsSync(journalPath)) fs.unlinkSync(journalPath);
      if (fs.existsSync(mirrorJournalPath)) fs.unlinkSync(mirrorJournalPath);
      if (fs.existsSync(freshnessPath)) fs.unlinkSync(freshnessPath);
      if (fs.existsSync(tempUserDir)) fs.rmdirSync(tempUserDir, { recursive: true });
    } catch {}
  };

  beforeEach(() => {
    cleanTempFiles();

    // Reset singleton instance
    (DatabaseFailoverEngine as any).instance = null;
    engine = DatabaseFailoverEngine.getInstance();

    mockNasClient = {
      from: vi.fn()
    };

    mockSupabaseClient = {
      from: vi.fn()
    };

    mockSupabaseAdmin = {
      from: vi.fn()
    };

    engine.registerClients({
      nas: mockNasClient,
      supabase: mockSupabaseClient,
      supabaseAdmin: mockSupabaseAdmin,
      makeGateway: mockSupabaseAdmin
    });
  });

  afterEach(() => {
    engine.stopBackgroundMonitoring();
    cleanTempFiles();
    vi.restoreAllMocks();
  });

  it('routes direct database access strictly to TrueNAS without Supabase fallback', () => {
    expect(engine.getActiveClient()).toBe(mockNasClient);
    expect(engine.getActiveQueryClient()).toBe(mockNasClient);
    expect(engine.getActiveQueryClient('make_orders')).toBe(mockNasClient);

    // Even if an internal field were mutated or Supabase mocks passed, Supabase fallback is decommissioned.
    (engine as any).activeTarget = 'supabase';
    expect(engine.getActiveClient()).toBe(mockNasClient);
    expect(engine.getActiveQueryClient('make_orders')).toBe(mockNasClient);

    engine.registerClients({ nas: null, supabase: mockSupabaseClient, supabaseAdmin: mockSupabaseAdmin });
    expect(() => engine.getActiveClient()).toThrow(/TrueNAS PostgreSQL client is not initialized/i);
    expect(() => engine.getActiveQueryClient('make_orders')).toThrow(/TrueNAS PostgreSQL client is not initialized/i);
  });

  describe('1. Fast Health Detection & Intermittent Product-Load Protection', () => {
    it('initializes and reports active status and freshness metadata', () => {
      const status = engine.getStatus();
      expect(status).toHaveProperty('activeTarget');
      expect(status).toHaveProperty('circuitState');
      expect(status).toHaveProperty('connectionTier');
      expect(status).toHaveProperty('metrics');
      expect(status).toHaveProperty('freshness');
      expect(status.freshness).toHaveProperty('isFallbackReady');
      expect(status.freshness).toHaveProperty('storageWarningState');
    });

    it('probes candidate endpoints and selects the fastest responding NAS url', async () => {
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url.includes(':3002')) {
          return Promise.resolve({ ok: true, status: 200 });
        }
        return Promise.reject(new Error('Connection refused'));
      });
      global.fetch = fetchMock as any;

      const online = await engine.checkNasConnectivity({
        localUrl: 'http://127.0.0.1:3001',
        tunnelUrl: 'http://127.0.0.1:3003',
        publicUrl: 'http://127.0.0.1:3002'
      });

      expect(online).toBe(true);
      const status = engine.getStatus();
      expect(status.isNasReachable).toBe(true);
      expect(status.activeNasUrl).toBe('http://127.0.0.1:3002');
      expect(status.connectionTier).toBe('nas_public');
    });

    it('prioritizes the last known working NAS URL on subsequent checks', async () => {
      const fetchMock = vi.fn().mockImplementation((url: string) => {
        if (url === 'http://127.0.0.1:3003') {
          return Promise.resolve({ ok: true, status: 200 });
        }
        return Promise.reject(new Error('Offline'));
      });
      global.fetch = fetchMock as any;

      await engine.checkNasConnectivity({
        tunnelUrl: 'http://127.0.0.1:3003'
      });
      expect(engine.getStatus().activeNasUrl).toBe('http://127.0.0.1:3003');

      fetchMock.mockClear();

      await engine.checkNasConnectivity({
        tunnelUrl: 'http://127.0.0.1:3003',
        publicUrl: 'http://127.0.0.1:3002'
      });

      expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:3003', expect.objectContaining({ method: 'HEAD' }));
    });

    it('never leaks CF-Access headers to loopback or unapproved lookalike DB tunnel URLs', async () => {
      const fetchMock = vi.fn().mockImplementation(() => Promise.reject(new Error('Offline')));
      global.fetch = fetchMock as any;

      await engine.checkNasConnectivity({
        localUrl: 'http://127.0.0.1:3001',
        publicUrl: 'http://127.0.0.1:3002',
        tunnelUrl: 'http://127.0.0.1:3003',
        cfHeaders: { 'CF-Access-Client-Id': 'cid', 'CF-Access-Client-Secret': 'csecret' },
      });

      const call = fetchMock.mock.calls.find(([url]) => url === 'http://127.0.0.1:3003');
      expect(call).toBeTruthy();
      expect(call?.[1]?.headers?.['CF-Access-Client-Id']).toBeUndefined();
      expect(call?.[1]?.headers?.['CF-Access-Client-Secret']).toBeUndefined();
    });

    it('treats a PostgREST authorization response as reachable but ignores an HTML gateway denial', async () => {
      global.fetch = vi.fn()
        .mockResolvedValueOnce({ status: 401, headers: { get: () => 'application/json' } })
        .mockResolvedValueOnce({ status: 403, headers: { get: () => 'text/html' } }) as any;

      expect(await (engine as any).pingUrl('http://nas/rest/v1/')).toBe(true);
      expect(await (engine as any).pingUrl('https://db.example/')).toBe(false);
    });
  });

  describe('2. NAS Timeout, Failure & Automatic Supabase Failover (Issue A)', () => {
    it('executes read from NAS when healthy', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;

      const mockData = [{ id: 1, product_name: 'Premium Dining Table' }];
      const queryFn = vi.fn().mockResolvedValue({ data: mockData, error: null });

      const res = await engine.executeRead(queryFn, 'test-catalog-read');
      expect(res.databaseUsed).toBe('nas');
      expect(res.data).toEqual(mockData);
      expect(queryFn).toHaveBeenCalledWith(mockNasClient);
    });

    it('fails closed without falling back to Supabase Cloud on NAS timeout/network error', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;

      const queryFn = vi.fn().mockImplementation((client: any) => {
        if (client === mockNasClient) {
          return Promise.resolve({ data: null, error: { message: 'fetch failed: ECONNREFUSED' } });
        }
        return Promise.resolve({ data: [{ id: 1, product_name: 'Should Not Call Supabase' }], error: null });
      });

      const res = await engine.executeRead(queryFn, 'load-product-catalog');

      expect(res.databaseUsed).toBe('nas');
      expect(res.data).toBeNull();
      expect(res.error?.message).toMatch(/decommissioned/i);
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queryFn).toHaveBeenCalledWith(mockNasClient);
      expect(queryFn).not.toHaveBeenCalledWith(mockSupabaseClient);
      expect(queryFn).not.toHaveBeenCalledWith(mockSupabaseAdmin);

      const status = engine.getStatus();
      expect(status.metrics.failoverQueries).toBe(0);
    });

    it('trips circuit breaker to DEGRADED state after 2 consecutive transient NAS failures', () => {
      expect(engine.getStatus().circuitState).toBe('healthy');

      // First transient failure: circuit stays healthy
      engine.recordNasFailure(new Error('fetch failed: ETIMEDOUT'));
      expect(engine.getStatus().circuitState).toBe('healthy');

      // Second consecutive transient failure: NOW trips to degraded with offline tier (no Supabase switch)
      engine.recordNasFailure(new Error('fetch failed: ETIMEDOUT'));
      expect(engine.getStatus().circuitState).toBe('degraded');
      expect(engine.getStatus().activeTarget).toBe('nas');
      expect(engine.getStatus().connectionTier).toBe('offline');
    });

  it('treats SQLSTATE 42501 as a reachable application authorization denial, not a transport failure', () => {
    expect(DatabaseFailoverEngine.isAuthorizationError({
      status: 403,
      code: '42501',
      message: 'MAKE order cancellation permission required.'
    })).toBe(true);
    expect(DatabaseFailoverEngine.isAuthorizationError({
      status: 401,
      code: 'PGRST301',
      message: 'Invalid JWT.'
    })).toBe(true);
  });

  it('trips circuit breaker IMMEDIATELY on hard failure (ECONNREFUSED)', () => {
      expect(engine.getStatus().circuitState).toBe('healthy');

      engine.recordNasFailure(new Error('ECONNREFUSED'));
      expect(engine.getStatus().circuitState).toBe('degraded');
      expect(engine.getStatus().activeTarget).toBe('nas');
      expect(engine.getStatus().connectionTier).toBe('offline');
    });

    it('keeps NAS marked reachable when its API rejects the database credential', () => {
      engine.recordNasFailure(new Error('Database authorization rejected: 401 Unauthorized (PostgREST authentication error)'));

      const status = engine.getStatus();
      expect(status.isNasReachable).toBe(true);
      expect(status.nasAuthorizationError).toContain('401 Unauthorized');
      expect(status.activeTarget).toBe('nas');
      expect(status.circuitState).toBe('degraded');
    });

    it('fails closed without falling back to Supabase after a NAS authorization rejection', async () => {
      (engine as any).circuitState = 'healthy';
      const queryFn = vi.fn().mockImplementation((client: any) => client === mockNasClient
        ? Promise.resolve({ data: null, error: { message: 'Database authorization rejected: 401 Unauthorized', status: 401 } })
        : Promise.resolve({ data: [{ id: 44 }], error: null }));

      const result = await engine.executeRead(queryFn, 'auth-fallback-read');

      expect(result.databaseUsed).toBe('nas');
      expect(result.data).toBeNull();
      expect(result.error?.message).toContain('401 Unauthorized');
      expect(queryFn).toHaveBeenCalledTimes(1);
      expect(queryFn).toHaveBeenCalledWith(mockNasClient);
      expect(engine.getStatus().isNasReachable).toBe(true);
      expect(engine.getStatus().nasAuthorizationError).toContain('401 Unauthorized');
    });

    it('fails closed on authorization-rejected writes without sending them to Supabase', async () => {
      (engine as any).circuitState = 'healthy';
      const row = { id: 45, product_code: 'AUTH-FAIL-CLOSED' };
      const writeFn = vi.fn().mockImplementation((client: any) => client === mockNasClient
        ? Promise.resolve({ data: null, error: { message: 'Database authorization rejected: 401 Unauthorized', status: 401 } })
        : Promise.resolve({ data: row, error: null }));

      const result = await engine.executeWrite(writeFn, {
        table: 'make_products', operation: 'insert', primaryKey: { name: 'id', value: 45 }, data: row
      }, 'auth-fallback-write');

      expect(result.databaseUsed).toBe('nas');
      expect(result.data).toBeNull();
      expect(result.error?.message).toContain('401 Unauthorized');
      expect(writeFn).toHaveBeenCalledTimes(1);
      expect(writeFn).toHaveBeenCalledWith(mockNasClient);
      expect(engine.getPendingJournalEntries().length).toBe(0);
      expect(engine.getStatus().isNasReachable).toBe(true);
    });

    it('short-circuits subsequent reads fail-closed (0ms wait) when circuit is DEGRADED', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'nas';

      const queryFn = vi.fn().mockResolvedValue({ data: [{ id: 10 }], error: null });

      const res = await engine.executeRead(queryFn, 'fast-read');
      expect(res.databaseUsed).toBe('nas');
      expect(res.data).toBeNull();
      expect(res.error?.message).toMatch(/decommissioned/i);
      expect(queryFn).not.toHaveBeenCalled();
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });

    it('fails closed for both MAKE and non-MAKE degraded reads/writes regardless of cloud options', async () => {
      (engine as any).circuitState = 'degraded';
      const queryFn = vi.fn().mockResolvedValue({ data: [], error: null });
      const writeFn = vi.fn().mockResolvedValue({ data: { id: 1 }, error: null });

      const readRes = await engine.executeRead(queryFn, 'make-catalog-read', { useServiceRoleForCloudFallback: true });
      const writeRes = await engine.executeWrite(writeFn, {
        table: 'make_orders', operation: 'insert', data: { order_number: 'MAKE-FAIL-CLOSED-1' }
      }, 'make-order-fallback');
      const nonMakeWrite = await engine.executeWrite(writeFn, { table: 'companies', operation: 'update', data: { id: 9 } });

      expect(readRes.databaseUsed).toBe('nas');
      expect(readRes.data).toBeNull();
      expect(readRes.error).toBeDefined();
      expect(writeRes.databaseUsed).toBe('nas');
      expect(writeRes.data).toBeNull();
      expect(writeRes.error).toBeDefined();
      expect(nonMakeWrite.databaseUsed).toBe('nas');
      expect(nonMakeWrite.data).toBeNull();
      expect(queryFn).not.toHaveBeenCalled();
      expect(writeFn).not.toHaveBeenCalled();
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });
  });

  describe('3. Bidirectional Durability (NAS Write Execution & Local Journal)', () => {
    it('executes primary NAS writes cleanly without queuing Supabase cloud mirrors', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;
      engine.registerClients({ nas: mockNasClient, supabase: mockSupabaseClient, supabaseAdmin: null });
      mockNasClient.from.mockReturnValue({
        insert: vi.fn(() => ({
          select: vi.fn(() => ({ single: vi.fn().mockResolvedValue({ data: { id: 700, order_number: 'MAKE-ADMIN-KEY-700' }, error: null }) }))
        }))
      });

      const result = await engine.executeWrite(
        client => client.from('make_orders').insert({ order_number: 'MAKE-ADMIN-KEY-700' }).select().single(),
        { table: 'make_orders', operation: 'insert', data: { order_number: 'MAKE-ADMIN-KEY-700' } },
        'nas-write-no-cloud-mirror'
      );

      expect(result.error).toBeNull();
      expect(result.databaseUsed).toBe('nas');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
      expect(engine.getStatus().pendingMirrorRetriesCount).toBe(0);
      expect(engine.getStatus().supabaseAdminConfigured).toBe(false);
    });

    it('refuses to overwrite a different global category with the same numeric ID', async () => {
      const upsert = vi.fn().mockResolvedValue({ error: null });
      const maybeSingle = vi.fn().mockResolvedValue({ data: { id: 4, code: 'OTHER', name: 'Different category' }, error: null });
      const selected = { eq: vi.fn(() => ({ maybeSingle })) };
      const client: any = { from: vi.fn(() => ({ select: vi.fn(() => selected), upsert })) };

      await expect((engine as any).mirrorWriteToCloud(client, {
        table: 'make_product_categories', operation: 'insert'
      }, { id: 4, code: 'MAKE-NEW', name: 'New category' })).rejects.toThrow(/identity conflict/i);
      expect(upsert).not.toHaveBeenCalled();
    });

    it('does not overwrite a cloud order when the same numeric ID belongs to another order reference', async () => {
      const upsert = vi.fn().mockResolvedValue({ error: null });
      const maybeSingle = vi.fn().mockResolvedValue({ data: { id: 38, order_number: 'MAKE-OTHER-ORDER' }, error: null });
      const selected = { eq: vi.fn(() => ({ maybeSingle })) };
      const tableClient = { select: vi.fn(() => selected), upsert };
      const client: any = { from: vi.fn(() => tableClient) };

      await expect((engine as any).mirrorWriteToCloud(client, {
        table: 'make_orders', operation: 'insert'
      }, { id: 38, order_number: 'MAKE-NEW-ORDER' })).rejects.toThrow(/refusing to overwrite a different order_number identity/i);
      expect(upsert).not.toHaveBeenCalled();
    });

    it('executes primary NAS writes sequentially without cloud mirroring side effects', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;
      const nasOrder: string[] = [];
      const cloudOrder: any[] = [];
      const cloudClient: any = {
        from: vi.fn((table: string) => ({
          upsert: vi.fn(() => { cloudOrder.push(table); return Promise.resolve({ error: null }); })
        }))
      };
      const nasClient: any = {
        from: vi.fn((table: string) => ({
          insert: vi.fn((row: any) => {
            nasOrder.push(table);
            return {
              select: vi.fn(() => ({
                single: vi.fn().mockResolvedValue({ data: { ...row, id: table === 'make_orders' ? 400 : 401 }, error: null })
              }))
            };
          })
        }))
      };
      engine.registerClients({ nas: nasClient, supabase: cloudClient, supabaseAdmin: cloudClient, makeGateway: cloudClient });

      await engine.executeWrite(client => client.from('make_orders').insert({ order_number: 'MAKE-QUEUE-400' }).select().single(), {
        table: 'make_orders', operation: 'insert', data: { order_number: 'MAKE-QUEUE-400' }
      });
      await engine.executeWrite(client => client.from('make_order_items').insert({ order_id: 400 }).select().single(), {
        table: 'make_order_items', operation: 'insert', data: { order_id: 400 }
      });
      expect(nasOrder).toEqual(['make_orders', 'make_order_items']);
      expect(cloudOrder).toEqual([]);
      expect(cloudClient.from).not.toHaveBeenCalled();
    });

    it('fails closed on degraded executeWrite without routing writes to Supabase', async () => {
      (engine as any).circuitState = 'degraded';

      const newProduct = {
        id: 999,
        product_code: 'OFFLINE-001',
        product_name: 'Offline Created Product',
        updated_at: new Date().toISOString()
      };

      const writeFn = vi.fn().mockResolvedValue({ data: newProduct, error: null });

      const res = await engine.executeWrite(
        writeFn,
        {
          table: 'make_products',
          operation: 'insert',
          primaryKey: { name: 'id', value: 999 },
          data: newProduct
        },
        'create-product-offline'
      );

      expect(res.databaseUsed).toBe('nas');
      expect(res.data).toBeNull();
      expect(res.error?.message).toMatch(/decommissioned/i);
      expect(writeFn).not.toHaveBeenCalled();
    });

    it('persists journal entries to disk and survives engine restarts', () => {
      (engine as any).circuitState = 'degraded';
      engine.journalWrite({
        table: 'make_products',
        operation: 'insert',
        data: { id: 888, product_name: 'Persisted Offline Product' }
      });

      (DatabaseFailoverEngine as any).instance = null;
      const restartedEngine = DatabaseFailoverEngine.getInstance();

      const pending = restartedEngine.getPendingJournalEntries();
      expect(pending.length).toBeGreaterThanOrEqual(1);
      expect(pending.some(e => e.data.product_name === 'Persisted Offline Product')).toBe(true);
    });

    it('deduplicates legacy mirror retry entries on disk and leaves processPendingMirrorRetries as a safe no-op', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;

      engine.journalMirrorRetry({
        table: 'make_products',
        operation: 'insert',
        primaryKey: { name: 'id', value: 123 },
        data: { id: 123, product_name: 'Mirror Test' }
      });

      const status = engine.getStatus();
      expect(status.pendingMirrorRetriesCount).toBe(1);

      const retryResult = await engine.processPendingMirrorRetries();
      expect(retryResult).toEqual({ succeeded: 0, failed: 0, discarded: 0 });
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });
  });

  describe('4. Insert, Update & DELETE Reconciliation', () => {
    it('idempotently reconciles pending offline writes to NAS upon recovery', async () => {
      engine.journalWrite({
        table: 'make_products',
        operation: 'insert',
        primaryKey: { name: 'id', value: 777 },
        data: {
          id: 777,
          product_code: 'RECOVER-001',
          product_name: 'Recovered Table',
          updated_at: '2026-09-29T12:00:00.000Z'
        }
      });

      expect(engine.getPendingJournalEntries().length).toBe(1);

      (engine as any).isNasReachable = true;
      const nasUpsertMock = vi.fn().mockResolvedValue({ error: null });
      const nasMaybeSingleMock = vi.fn().mockResolvedValue({ data: null });

      mockNasClient.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: nasMaybeSingleMock
          })
        }),
        upsert: nasUpsertMock
      });

      const reconcileResult = await engine.reconcileFallbackWrites();

      expect(reconcileResult.reconciled).toBe(1);
      expect(reconcileResult.failed).toBe(0);
      expect(engine.getPendingJournalEntries().length).toBe(0);

      expect(nasUpsertMock).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 777,
          product_code: 'RECOVER-001'
        })
      );

      expect(engine.getStatus().circuitState).toBe('healthy');
      expect(engine.getStatus().activeTarget).toBe('nas');
    });

    it('safely reconciles DELETE operations so deleted items are NOT resurrected on NAS', async () => {
      // Record a delete operation performed during offline outage
      engine.journalWrite({
        table: 'make_products',
        operation: 'delete',
        primaryKey: { name: 'id', value: 654 }
      });

      (engine as any).isNasReachable = true;
      const nasDeleteMock = vi.fn().mockReturnValue({
        eq: vi.fn().mockResolvedValue({ error: null })
      });

      mockNasClient.from.mockReturnValue({
        delete: nasDeleteMock
      });

      const res = await engine.reconcileFallbackWrites();
      expect(res.reconciled).toBe(1);
      expect(nasDeleteMock().eq).toHaveBeenCalledWith('id', 654);
    });

    it('resolves conflicts: does NOT overwrite newer NAS data with stale fallback data', async () => {
      const nasRow = {
        id: 555,
        product_name: 'Updated on NAS by Another Terminal',
        updated_at: '2026-09-29T15:00:00.000Z'
      };

      engine.journalWrite({
        table: 'make_products',
        operation: 'update',
        primaryKey: { name: 'id', value: 555 },
        data: {
          id: 555,
          product_name: 'Stale Fallback Edit',
          updated_at: '2026-09-29T14:00:00.000Z'
        }
      });

      (engine as any).isNasReachable = true;
      const nasUpsertMock = vi.fn().mockResolvedValue({ error: null });

      mockNasClient.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            maybeSingle: vi.fn().mockResolvedValue({ data: nasRow })
          })
        }),
        upsert: nasUpsertMock
      });

      const res = await engine.reconcileFallbackWrites();
      expect(res.reconciled).toBe(1);
      expect(nasUpsertMock).not.toHaveBeenCalled();
    });

    it('re-running reconciliation multiple times is strictly idempotent', async () => {
      (engine as any).isNasReachable = true;
      // When queue is empty, returns 0 and does not error
      const firstRun = await engine.reconcileFallbackWrites();
      const secondRun = await engine.reconcileFallbackWrites();
      expect(firstRun.reconciled).toBe(0);
      expect(secondRun.reconciled).toBe(0);
    });
  });

  describe('5. Automated Fallback Bootstrap & Freshness Tracking', () => {
    it('keeps Supabase fallback bootstrap decommissioned without calling cloud clients', async () => {
      (engine as any).isNasReachable = true;
      mockSupabaseAdmin.from.mockClear();

      const bootstrapResult = await engine.bootstrapFallbackDataset();
      expect(bootstrapResult.success).toBe(false);
      expect(bootstrapResult.syncedTables).toEqual({});
      expect(bootstrapResult.error).toMatch(/decommissioned/i);
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });

    it('refuses client-side bootstrap even when fallback appears empty (desktop has no service_role)', async () => {
      (engine as any).isNasReachable = true;
      mockSupabaseAdmin.from.mockClear();

      const triggered = await engine.checkAndBootstrapFallbackIfEmpty();
      expect(triggered).toBe(false);
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });
  });

  describe('6. Decommissioned Supabase Cloud Retention & Pruning', () => {
    it('returns clean no-op retention metrics without contacting Supabase Cloud', async () => {
      mockSupabaseAdmin.from.mockClear();
      const audit = await engine.maintainSupabaseRetention();

      expect(audit).toEqual({
        prunedOrders: 0,
        estimatedFallbackSizeMb: 0,
        warningState: 'ok'
      });
      expect(mockSupabaseAdmin.from).not.toHaveBeenCalled();
    });
  });
});
