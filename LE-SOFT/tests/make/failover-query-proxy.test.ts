import { describe, expect, it, vi } from 'vitest';
import { createFailoverAwareQueryProxy } from '../../electron/services/FailoverQueryProxy';

function makeBuilder(result: any, calls: any[] = []) {
    const builder: any = {};
    for (const method of ['insert', 'update', 'upsert', 'delete', 'select', 'eq', 'single', 'maybeSingle', 'order', 'limit']) {
        builder[method] = (...args: any[]) => {
            calls.push([method, ...args]);
            return builder;
        };
    }
    builder.then = (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject);
    return builder;
}

describe('MAKE failover query proxy', () => {
    it('routes a direct fluent MAKE insert through the failover engine and returns generated row data', async () => {
        const executed: any[] = [];
        const engine: any = {
            executeWrite: vi.fn(async (write: any, metadata: any, description: string) => {
                executed.push({ metadata, description });
                const client = { from: vi.fn(() => makeBuilder({ data: { id: 81, order_number: 'MAKE-TEST-81' }, error: null })) };
                const result = await write(client);
                return { ...result, databaseUsed: 'nas' };
            })
        };
        const proxy = createFailoverAwareQueryProxy('make_orders', makeBuilder(null), engine);
        const result = await (proxy as any)
            .insert({ order_number: 'MAKE-TEST-81', customer_name: 'Test' })
            .select('id, order_number')
            .single();

        expect(result.data).toEqual({ id: 81, order_number: 'MAKE-TEST-81' });
        expect(executed[0].metadata).toMatchObject({
            table: 'make_orders',
            operation: 'insert',
            data: { order_number: 'MAKE-TEST-81', customer_name: 'Test' }
        });
        expect(executed[0].description).toContain('MAKE make_orders insert');
    });

    it('requests generated IDs when direct MAKE inserts omit a returning projection', async () => {
        const replayedCalls: any[] = [];
        const engine: any = {
            executeWrite: vi.fn(async (write: any) => {
                const client = { from: vi.fn(() => makeBuilder({ data: { id: 82 }, error: null }, replayedCalls)) };
                return write(client);
            })
        };
        const proxy = createFailoverAwareQueryProxy('make_order_updates', makeBuilder(null), engine);
        await (proxy as any).insert({ order_id: 82, note: 'created' });
        expect(replayedCalls).toContainEqual(['select', '*']);
    });

    it('captures equality filters for mirrored deletions', async () => {
        const executed: any[] = [];
        const engine: any = {
            executeWrite: vi.fn(async (_write: any, metadata: any) => {
                executed.push(metadata);
                return { data: null, error: null, databaseUsed: 'nas' };
            })
        };
        const proxy = createFailoverAwareQueryProxy('make_order_items', makeBuilder(null), engine);
        await (proxy as any).delete().eq('order_id', 9);
        expect(executed[0]).toMatchObject({
            table: 'make_order_items', operation: 'delete',
            filter: [{ column: 'order_id', value: 9 }]
        });
    });

    it('does not route read-only queries through the write path', async () => {
        const engine: any = { executeWrite: vi.fn() };
        const builder = makeBuilder({ data: [{ id: 1 }], error: null });
        const proxied = createFailoverAwareQueryProxy('products', builder, engine);
        await proxied;
        expect(engine.executeWrite).not.toHaveBeenCalled();
    });
});
