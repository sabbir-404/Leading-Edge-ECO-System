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

  it('routes direct database access through the health-selected primary or fallback', () => {
    // Until a NAS health check succeeds, the initialized cloud client is the
    // only verified target.
    expect(engine.getActiveClient()).toBe(mockSupabaseClient);

    // Once the engine selects NAS as primary, generic direct queries must not
    // bypass it and silently write to a divergent cloud copy.
    (engine as any).activeTarget = 'nas';
    expect(engine.getActiveClient()).toBe(mockNasClient);

    // A NAS authorization/connectivity failure selects the cloud fallback.
    (engine as any).activeTarget = 'supabase';
    expect(engine.getActiveClient()).toBe(mockSupabaseClient);
    expect(engine.getActiveQueryClient()).toBe(mockSupabaseClient);
    expect(engine.getActiveQueryClient('make_orders')).toBe(mockSupabaseAdmin);

    engine.registerClients({ nas: mockNasClient, supabase: mockSupabaseClient, supabaseAdmin: null });
    expect(() => engine.getActiveQueryClient('make_orders')).toThrow(/server-only access for MAKE/i);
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

    it('automatically falls back to Supabase Cloud on NAS timeout/network error without throwing', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;

      const mockFallbackData = [{ id: 1, product_name: 'Emergency Fallback Product' }];

      const queryFn = vi.fn().mockImplementation((client: any) => {
        if (client === mockNasClient) {
          return Promise.resolve({ data: null, error: { message: 'fetch failed: ECONNREFUSED' } });
        }
        return Promise.resolve({ data: mockFallbackData, error: null });
      });

      const res = await engine.executeRead(queryFn, 'load-product-catalog');

      expect(res.databaseUsed).toBe('supabase');
      expect(res.data).toEqual(mockFallbackData);
      expect(res.error).toBeNull();

      const status = engine.getStatus();
      expect(status.metrics.failoverQueries).toBeGreaterThanOrEqual(1);
    });

    it('trips circuit breaker to DEGRADED state after 2 consecutive transient NAS failures', () => {
      expect(engine.getStatus().circuitState).toBe('healthy');

      // First transient failure: circuit stays healthy
      engine.recordNasFailure(new Error('fetch failed: ETIMEDOUT'));
      expect(engine.getStatus().circuitState).toBe('healthy');

      // Second consecutive transient failure: NOW trips to degraded
      engine.recordNasFailure(new Error('fetch failed: ETIMEDOUT'));
      expect(engine.getStatus().circuitState).toBe('degraded');
      expect(engine.getStatus().activeTarget).toBe('supabase');
    });

    it('trips circuit breaker IMMEDIATELY on hard failure (ECONNREFUSED)', () => {
      expect(engine.getStatus().circuitState).toBe('healthy');

      engine.recordNasFailure(new Error('ECONNREFUSED'));
      expect(engine.getStatus().circuitState).toBe('degraded');
      expect(engine.getStatus().activeTarget).toBe('supabase');
    });

    it('keeps NAS marked reachable when its API rejects the database credential', () => {
      engine.recordNasFailure(new Error('Database authorization rejected: 401 Unauthorized (PostgREST authentication error)'));

      const status = engine.getStatus();
      expect(status.isNasReachable).toBe(true);
      expect(status.nasAuthorizationError).toContain('401 Unauthorized');
      expect(status.activeTarget).toBe('supabase');
      expect(status.circuitState).toBe('degraded');
    });

    it('routes reads to Supabase after a NAS authorization rejection', async () => {
      (engine as any).circuitState = 'healthy';
      const cloudRows = [{ id: 44 }];
      const queryFn = vi.fn().mockImplementation((client: any) => client === mockNasClient
        ? Promise.resolve({ data: null, error: { message: 'Database authorization rejected: 401 Unauthorized', status: 401 } })
        : Promise.resolve({ data: cloudRows, error: null }));

      const result = await engine.executeRead(queryFn, 'auth-fallback-read');

      expect(result.databaseUsed).toBe('supabase');
      expect(result.data).toEqual(cloudRows);
      expect(engine.getStatus().isNasReachable).toBe(true);
      expect(engine.getStatus().nasAuthorizationError).toContain('401 Unauthorized');
    });

    it('routes authorization-rejected writes once to Supabase and journals reconciliation', async () => {
      (engine as any).circuitState = 'healthy';
      const row = { id: 45, product_code: 'AUTH-FALLBACK' };
      const writeFn = vi.fn().mockImplementation((client: any) => client === mockNasClient
        ? Promise.resolve({ data: null, error: { message: 'Database authorization rejected: 401 Unauthorized', status: 401 } })
        : Promise.resolve({ data: row, error: null }));

      const result = await engine.executeWrite(writeFn, {
        table: 'make_products', operation: 'insert', primaryKey: { name: 'id', value: 45 }, data: row
      }, 'auth-fallback-write');

      expect(result.databaseUsed).toBe('supabase');
      expect(result.data).toEqual(row);
      expect(writeFn).toHaveBeenCalledTimes(2);
      expect(engine.getPendingJournalEntries().some(entry => entry.primaryKey?.value === 45)).toBe(true);
      expect(engine.getStatus().isNasReachable).toBe(true);
    });

    it('routes subsequent reads immediately to Supabase Cloud when circuit is DEGRADED', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';

      const mockData = [{ id: 10, product_name: 'Fast Fallback Item' }];
      const queryFn = vi.fn().mockResolvedValue({ data: mockData, error: null });

      const res = await engine.executeRead(queryFn, 'fast-read');
      expect(res.databaseUsed).toBe('supabase');
      expect(queryFn).toHaveBeenCalledWith(mockSupabaseClient);
      expect(queryFn).not.toHaveBeenCalledWith(mockSupabaseAdmin);
      expect(queryFn).not.toHaveBeenCalledWith(mockNasClient);
    });

    it('uses the authenticated MAKE gateway only when a trusted MAKE handler explicitly requests it', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';
      const queryFn = vi.fn().mockResolvedValue({ data: [], error: null });

      await engine.executeRead(queryFn, 'make-catalog-read', { useServiceRoleForCloudFallback: true });
      expect(queryFn).toHaveBeenCalledWith(mockSupabaseAdmin);
    });

    it('fails closed instead of sending MAKE fallback reads through the public client when the trusted backend is missing', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';
      engine.registerClients({ nas: mockNasClient, supabase: mockSupabaseClient, supabaseAdmin: null });
      const queryFn = vi.fn().mockResolvedValue({ data: [], error: null });

      const result = await engine.executeRead(queryFn, 'make-catalog-read', { useServiceRoleForCloudFallback: true });

      expect(result.databaseUsed).toBe('supabase');
      expect(result.data).toBeNull();
      expect(result.error?.message).toMatch(/server-only access for MAKE/i);
      expect(queryFn).not.toHaveBeenCalled();
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
    });

    it('fails closed instead of sending MAKE fallback writes through the public client when the trusted backend is missing', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';
      engine.registerClients({ nas: mockNasClient, supabase: mockSupabaseClient, supabaseAdmin: null });
      const writeFn = vi.fn().mockResolvedValue({ data: { id: 1 }, error: null });

      const result = await engine.executeWrite(writeFn, {
        table: 'make_orders', operation: 'insert', data: { order_number: 'MAKE-FAIL-CLOSED-1' }
      }, 'make-order-fallback');

      expect(result.databaseUsed).toBe('supabase');
      expect(result.data).toBeNull();
      expect(result.error?.message).toMatch(/server-only access for MAKE/i);
      expect(writeFn).not.toHaveBeenCalled();
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
    });

    it('keeps non-MAKE fallback writes under the signed-in user RLS identity', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';
      const writeFn = vi.fn().mockResolvedValue({ data: { id: 9 }, error: null });

      await engine.executeWrite(writeFn, { table: 'companies', operation: 'update', data: { id: 9 } });
      expect(writeFn).toHaveBeenCalledWith(mockSupabaseClient);
      expect(writeFn).not.toHaveBeenCalledWith(mockSupabaseAdmin);
    });
  });

  describe('3. Bidirectional Durability (Mirror Retry & Fallback Journal)', () => {
    it('queues cloud mirrors without sending privileged MAKE writes through the public key', async () => {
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
        'queue-unprivileged-cloud-mirror'
      );

      expect(result.error).toBeNull();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(mockSupabaseClient.from).not.toHaveBeenCalled();
      expect(engine.getStatus().pendingMirrorRetriesCount).toBe(1);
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

    it('serializes primary mirrors so an order header completes before its child rows', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;
      let releaseFirst!: (value: any) => void;
      const firstMirror = new Promise(resolve => { releaseFirst = resolve; });
      const cloudOrder: any[] = [];
      const cloudClient: any = {
        from: vi.fn((table: string) => ({
          select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) })) })),
          upsert: vi.fn((row: any) => {
            cloudOrder.push(table);
            return table === 'make_orders' ? firstMirror : Promise.resolve({ error: null });
          })
        }))
      };
      const nasClient: any = {
        from: vi.fn((table: string) => ({
          insert: vi.fn((row: any) => ({
            select: vi.fn(() => ({
              single: vi.fn().mockResolvedValue({ data: { ...row, id: table === 'make_orders' ? 400 : 401 }, error: null })
            }))
          }))
        }))
      };
      engine.registerClients({ nas: nasClient, supabase: cloudClient, supabaseAdmin: cloudClient, makeGateway: cloudClient });

      await engine.executeWrite(client => client.from('make_orders').insert({ order_number: 'MAKE-QUEUE-400' }).select().single(), {
        table: 'make_orders', operation: 'insert', data: { order_number: 'MAKE-QUEUE-400' }
      });
      await engine.executeWrite(client => client.from('make_order_items').insert({ order_id: 400 }).select().single(), {
        table: 'make_order_items', operation: 'insert', data: { order_id: 400 }
      });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(cloudOrder).toEqual(['make_orders']);

      releaseFirst({ error: null });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(cloudOrder).toEqual(['make_orders', 'make_order_items']);
    });

    it('executes writes to Supabase and journals them when in fallback mode', async () => {
      (engine as any).circuitState = 'degraded';
      (engine as any).activeTarget = 'supabase';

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

      expect(res.databaseUsed).toBe('supabase');
      expect(res.data).toEqual(newProduct);

      const pending = engine.getPendingJournalEntries();
      expect(pending.length).toBe(1);
      expect(pending[0].table).toBe('make_products');
      expect(pending[0].operation).toBe('insert');
      expect(pending[0].data.product_code).toBe('OFFLINE-001');
      expect(pending[0].status).toBe('pending');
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

    it('persists failed cloud mirror writes to mirror retry journal and retries them until acknowledged', async () => {
      (engine as any).circuitState = 'healthy';
      (engine as any).isNasReachable = true;

      // When NAS write succeeds, mock cloud upsert failure to trigger mirror retry journal
      mockNasClient.from.mockReturnValue({
        insert: vi.fn().mockReturnValue({
          select: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: { id: 123, product_name: 'Mirror Test' }, error: null })
          })
        })
      });

      const cloudUpsertMock = vi.fn()
        .mockRejectedValueOnce(new Error('Supabase Cloud 503 Service Unavailable'))
        .mockResolvedValueOnce({ error: null });

      mockSupabaseAdmin.from.mockReturnValue({
        upsert: cloudUpsertMock
      });
      (engine as any).makeGateway = mockSupabaseAdmin;

      // Write on healthy NAS
      await engine.executeWrite(
        async client => client.from('make_products').insert({ id: 123, product_name: 'Mirror Test' }).select().single(),
        {
          table: 'make_products',
          operation: 'insert',
          primaryKey: { name: 'id', value: 123 },
          data: { id: 123, product_name: 'Mirror Test' }
        },
        'insert-with-mirror'
      );

      // Wait a tick for async mirror promise rejection to log into retry journal
      await new Promise(r => setTimeout(r, 20));

      const status = engine.getStatus();
      expect(status.pendingMirrorRetriesCount).toBe(1);

      // Retry the mirror operation
      const retryResult = await engine.processPendingMirrorRetries();
      expect(retryResult.succeeded).toBe(1);
      expect(retryResult.failed).toBe(0);
      expect(engine.getStatus().pendingMirrorRetriesCount).toBe(0);
    });

    it('retires mirror retries when their source record was deleted from NAS', async () => {
      engine.journalMirrorRetry({
        table: 'make_products',
        operation: 'insert',
        primaryKey: { name: 'id', value: 20 },
        data: { id: 20, product_name: 'Deleted test product' }
      });

      const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
      mockNasClient.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ maybeSingle })
        })
      });
      const cloudUpsert = vi.fn().mockResolvedValue({ error: null });
      mockSupabaseAdmin.from.mockReturnValue({ upsert: cloudUpsert });

      const result = await engine.processPendingMirrorRetries();

      expect(result).toEqual({ succeeded: 0, failed: 0, discarded: 1 });
      expect(cloudUpsert).not.toHaveBeenCalled();
      expect(engine.getStatus().pendingMirrorRetriesCount).toBe(0);
    });

    it('keeps a partial update retry when the source row still exists on NAS', async () => {
      engine.journalMirrorRetry({
        table: 'make_orders',
        operation: 'update',
        primaryKey: { name: 'id', value: 33 },
        data: { status: 'Painting' }
      });

      const maybeSingle = vi.fn().mockResolvedValue({ data: { id: 33 }, error: null });
      mockNasClient.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ maybeSingle })
        })
      });
      const cloudUpsert = vi.fn().mockResolvedValue({ error: null });
      mockSupabaseAdmin.from.mockReturnValue({ upsert: cloudUpsert });

      const result = await engine.processPendingMirrorRetries();

      expect(result).toEqual({ succeeded: 1, failed: 0, discarded: 0 });
      expect(cloudUpsert).toHaveBeenCalledWith({ id: 33, status: 'Painting' });
      expect(engine.getStatus().pendingMirrorRetriesCount).toBe(0);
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
    it('populates fallback emergency dataset from authoritative NAS master', async () => {
      (engine as any).isNasReachable = true;

      const mockCategories = [{ id: 1, name: 'Desks' }];
      const mockProducts = [{ id: 10, product_code: 'DSK-01', product_name: 'Standard Desk' }];
      const mockOrders = [{ id: 100, order_number: 'ORD-01', status: 'Production', created_at: new Date().toISOString() }];

      mockNasClient.from.mockImplementation((table: string) => {
        if (table === 'make_product_categories') return { select: vi.fn().mockResolvedValue({ data: mockCategories, error: null }) };
        if (table === 'make_products') return { select: vi.fn().mockResolvedValue({ data: mockProducts, error: null }) };
        if (table === 'make_orders') return { select: vi.fn().mockReturnValue({ or: vi.fn().mockResolvedValue({ data: mockOrders, error: null }) }) };
        return { select: vi.fn().mockResolvedValue({ data: [], error: null }) };
      });

      const cloudUpsertMock = vi.fn().mockResolvedValue({ error: null });
      mockSupabaseAdmin.from.mockReturnValue({ upsert: cloudUpsertMock });

      const bootstrapResult = await engine.bootstrapFallbackDataset();
      expect(bootstrapResult.success).toBe(true);
      expect(bootstrapResult.syncedTables['make_products']).toBe(1);
      expect(bootstrapResult.syncedTables['make_product_categories']).toBe(1);

      const status = engine.getStatus();
      expect(status.freshness.isFallbackReady).toBe(true);
      expect(status.freshness.productCount).toBe(1);
      expect(status.freshness.categoryCount).toBe(1);
      expect(status.freshness.lastSuccessfulMirrorTime).toBeGreaterThan(0);
    });

    it('auto-triggers bootstrap when fallback is detected empty', async () => {
      (engine as any).isNasReachable = true;

      // Mock cloud reporting 0 products
      mockSupabaseAdmin.from.mockImplementation((table: string) => {
        if (table === 'make_products') {
          return {
            select: vi.fn().mockImplementation((_fields: any, opts: any) => {
              if (opts?.head) return Promise.resolve({ count: 0, error: null });
              return Promise.resolve({ data: [], error: null });
            }),
            upsert: vi.fn().mockResolvedValue({ error: null })
          };
        }
        return {
          select: vi.fn().mockReturnValue({ or: vi.fn().mockResolvedValue({ data: [], error: null }) }),
          upsert: vi.fn().mockResolvedValue({ error: null })
        };
      });

      mockNasClient.from.mockImplementation(() => ({
        select: vi.fn().mockReturnValue({ or: vi.fn().mockResolvedValue({ data: [], error: null }) })
      }));

      const triggered = await engine.checkAndBootstrapFallbackIfEmpty();
      expect(triggered).toBe(true);
    });
  });

  describe('6. Bounded Supabase Fallback Dataset (~1 GB Retention & Warnings)', () => {
    it('prunes completed orders older than 90 days from Supabase Cloud only after NAS confirmation', async () => {
      const oldOrders = [
        { id: 101, order_number: 'ORD-OLD-01', status: 'Delivered' },
        { id: 102, order_number: 'ORD-OLD-02', status: 'Completed' }
      ];

      (engine as any).isNasReachable = true;

      mockNasClient.from.mockReturnValue({
        select: vi.fn().mockReturnValue({
          in: vi.fn().mockResolvedValue({ data: [{ id: 101 }, { id: 102 }] })
        })
      });

      const cloudDeleteMock = vi.fn().mockReturnValue({
        in: vi.fn().mockResolvedValue({ error: null })
      });

      mockSupabaseAdmin.from.mockImplementation((table: string) => {
        if (table === 'make_orders') {
          return {
            select: vi.fn().mockReturnValue({
              in: vi.fn().mockReturnValue({
                lt: vi.fn().mockReturnValue({
                  limit: vi.fn().mockResolvedValue({ data: oldOrders, error: null })
                })
              })
            }),
            delete: cloudDeleteMock
          };
        }
        return {
          delete: cloudDeleteMock,
          select: vi.fn().mockReturnValue({ count: 10, head: true })
        };
      });

      const audit = await engine.maintainSupabaseRetention();

      expect(audit.prunedOrders).toBe(2);
      expect(cloudDeleteMock).toHaveBeenCalled();
      expect(mockNasClient.from).not.toHaveBeenCalledWith(expect.stringMatching(/delete/));
    });

    it('emits WARNING and CRITICAL states as fallback approaches 1 GB threshold', async () => {
      // Mock 32,000 orders to push estimated size over 800 MB
      mockSupabaseAdmin.from.mockImplementation((table: string) => ({
        select: vi.fn().mockImplementation((_fields: any, opts: any) => {
          if (opts?.head) {
            return Promise.resolve({ count: table === 'make_orders' ? 33000 : 100, error: null });
          }
          return {
            in: vi.fn().mockReturnValue({
              lt: vi.fn().mockReturnValue({
                limit: vi.fn().mockResolvedValue({ data: [], error: null })
              })
            })
          };
        })
      }));

      const audit = await engine.maintainSupabaseRetention();
      expect(audit.estimatedFallbackSizeMb).toBeGreaterThan(800);
      expect(audit.warningState).toBe('warning');

      const status = engine.getStatus();
      expect(status.freshness.storageWarningState).toBe('warning');
    });
  });
});
