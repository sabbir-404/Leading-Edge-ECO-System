/**
 * Converts Supabase/PostgREST error objects or unknown failure values into
 * proper Error instances so Electron IPC preserves `.message` and `.code`
 * instead of serializing plain objects as "[object Object]".
 */
export function toError(err: unknown, fallback = 'Database operation failed'): Error {
    if (err instanceof Error) return err;
    if (err && typeof err === 'object') {
        const record = err as Record<string, any>;
        const message = typeof record.message === 'string' && record.message.trim()
            ? record.message
            : fallback;
        const wrapped = new Error(message);
        if (record.code !== undefined) (wrapped as any).code = record.code;
        if (record.details !== undefined) (wrapped as any).details = record.details;
        if (record.hint !== undefined) (wrapped as any).hint = record.hint;
        return wrapped;
    }
    return new Error(typeof err === 'string' && err.trim() ? err : fallback);
}

/**
 * Returns true if a Supabase/PostgREST/PostgreSQL error indicates a missing
 * table, RPC function, or column in the active schema cache / relation.
 */
export function isMissingSchemaError(err: unknown): boolean {
    if (!err || typeof err !== 'object') return false;
    const record = err as Record<string, any>;
    const code = String(record.code || '').toUpperCase();
    const status = Number(record.status || record.statusCode || 0);
    const msg = String(record.message || '');
    return (
        code === 'PGRST204' ||
        code === 'PGRST205' ||
        code === 'PGRST202' ||
        code === '42703' ||
        code === '42P01' ||
        code === '42883' ||
        status === 404 ||
        /Could not find the (table|function|'.*' column)/i.test(msg) ||
        /column .* does not exist/i.test(msg) ||
        /relation .* does not exist/i.test(msg)
    );
}
