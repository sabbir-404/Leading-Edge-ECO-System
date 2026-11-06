import type { DatabaseFailoverEngine } from './DatabaseFailoverEngine';

type QueryCall = { method: string; args: any[] };
type QueryState = {
    table: string;
    calls: QueryCall[];
    operation?: 'insert' | 'update' | 'upsert' | 'delete';
    payload?: any;
};

const WRITE_METHODS = new Set(['insert', 'update', 'upsert', 'delete']);

function getWriteMetadata(state: QueryState) {
    const equalities = state.calls
        .filter(call => call.method === 'eq' && typeof call.args[0] === 'string')
        .map(call => ({ column: call.args[0], value: call.args[1] }));
    const idEquality = equalities.find(filter => filter.column === 'id');
    const onConflict = state.calls.find(call => call.method === 'upsert')?.args?.[1]?.onConflict;
    let primaryKey = idEquality ? { name: 'id', value: idEquality.value } : undefined;

    if (!primaryKey && typeof onConflict === 'string' && onConflict.trim() && state.payload && !Array.isArray(state.payload)) {
        const conflictColumn = onConflict.split(',')[0].trim();
        if (conflictColumn && state.payload[conflictColumn] !== undefined) {
            primaryKey = { name: conflictColumn, value: state.payload[conflictColumn] };
        }
    }

    return {
        table: state.table,
        operation: state.operation!,
        primaryKey,
        data: state.payload,
        filter: equalities.length > 0 ? equalities : undefined
    };
}

/**
 * MAKE queries historically used the active PostgREST client directly, which
 * routed writes to NAS but skipped the failover engine's durable cloud mirror.
 * This query-builder proxy preserves Supabase's fluent API while sending MAKE
 * mutations through the same primary/fallback journal used by explicit writes.
 */
export function createFailoverAwareQueryProxy<T extends object>(
    table: string,
    initialBuilder: T,
    engine: DatabaseFailoverEngine
): T {
    const state: QueryState = { table, calls: [] };

    const wrap = (builder: any): any => new Proxy(builder, {
        get(target, property, receiver) {
            if (property === 'then') {
                if (!state.operation) {
                    const nativeThen = Reflect.get(target, property, target);
                    return typeof nativeThen === 'function' ? nativeThen.bind(target) : nativeThen;
                }
                return (resolve: (value: any) => any, reject: (reason: any) => any) => {
                    const metadata = getWriteMetadata(state);
                    const write = (client: any) => {
                        let query: any = client.from(state.table);
                        let hasSelect = false;
                        for (const call of state.calls) {
                            query = query[call.method](...call.args);
                            if (call.method === 'select') hasSelect = true;
                        }
                        // Return generated IDs so NAS inserts can be mirrored and
                        // replayed idempotently even when the caller did not request rows.
                        if (state.operation !== 'delete' && !hasSelect) query = query.select('*');
                        return query;
                    };
                    return engine.executeWrite(write, metadata, `MAKE ${state.table} ${state.operation}`)
                        .then(resolve, reject);
                };
            }

            const value = Reflect.get(target, property, target);
            if (typeof value !== 'function') return value;

            return (...args: any[]) => {
                const nextBuilder = value.apply(target, args);
                if (typeof property === 'string') {
                    state.calls.push({ method: property, args });
                    if (WRITE_METHODS.has(property)) {
                        state.operation = property as QueryState['operation'];
                        state.payload = property === 'delete' ? undefined : args[0];
                    }
                }
                return nextBuilder && typeof nextBuilder === 'object' ? wrap(nextBuilder) : nextBuilder;
            };
        }
    });

    return wrap(initialBuilder);
}
