import { decryptObject, decryptRows } from '../../field-encryption';

/**
 * Extracts deduplicated positive integer IDs so PostgREST `.in('id', ...)` queries
 * never pass null, empty strings, or external UUIDs into integer columns.
 */
export function extractPositiveIntIds(values: unknown[]): number[] {
    const ids = new Set<number>();
    for (const val of values) {
        if (typeof val === 'number') {
            if (Number.isInteger(val) && val > 0) ids.add(val);
            continue;
        }
        if (typeof val === 'string') {
            const trimmed = val.trim();
            if (/^\d+$/.test(trimmed)) {
                const parsed = Number(trimmed);
                if (Number.isSafeInteger(parsed) && parsed > 0) ids.add(parsed);
            }
        }
    }
    return Array.from(ids);
}

/**
 * Batch-fetches `users(id, full_name)` without requiring a PostgreSQL foreign key
 * (supports TrueNAS external identity columns such as `make_orders.salesman_id`
 * and `notifications.sender_id`).
 */
export async function fetchUserFullNamesById(
    client: any,
    rawIds: unknown[]
): Promise<Map<number, string>> {
    const ids = extractPositiveIntIds(rawIds);
    const map = new Map<number, string>();
    if (!ids.length || !client) return map;

    try {
        const { data, error } = await client
            .from('users')
            .select('id, full_name')
            .in('id', ids);

        if (error) {
            console.warn('[RelationLookup] Failed to fetch user names, using fallbacks:', error.message || error);
            return map;
        }

        const decrypted = decryptRows(data || []);
        for (const row of decrypted) {
            const uid = Number(row?.id);
            const fullName = typeof row?.full_name === 'string' ? row.full_name.trim() : '';
            if (Number.isInteger(uid) && uid > 0 && fullName) {
                map.set(uid, fullName);
            }
        }
    } catch (err: any) {
        console.warn('[RelationLookup] Exception fetching user names:', err?.message || err);
    }

    return map;
}

/**
 * Batch-fetches `bills(id, invoice_number)` by bill_id without requiring an
 * embedded PostgREST resource join.
 */
export async function fetchBillInvoicesById(
    client: any,
    rawIds: unknown[]
): Promise<Map<number, string>> {
    const ids = extractPositiveIntIds(rawIds);
    const map = new Map<number, string>();
    if (!ids.length || !client) return map;

    try {
        const { data, error } = await client
            .from('bills')
            .select('id, invoice_number')
            .in('id', ids);

        if (error) {
            console.warn('[RelationLookup] Failed to fetch bill invoice numbers:', error.message || error);
            return map;
        }

        for (const row of data || []) {
            const dec = decryptObject(row);
            const bid = Number(dec?.id);
            const inv = typeof dec?.invoice_number === 'string' ? dec.invoice_number.trim() : '';
            if (Number.isInteger(bid) && bid > 0 && inv) {
                map.set(bid, inv);
            }
        }
    } catch (err: any) {
        console.warn('[RelationLookup] Exception fetching bill invoice numbers:', err?.message || err);
    }

    return map;
}

/**
 * Decrypts MAKE order rows and enriches `salesman_name` and `bill_invoice_number`
 * using batched separate queries (no `users!make_orders_salesman_id_fkey` join).
 */
export async function enrichMakeOrders(
    client: any,
    rawOrders: any[]
): Promise<any[]> {
    const orders = decryptRows(rawOrders || []);
    if (!orders.length) return [];

    const salesmanIds = orders.map((o: any) => o?.salesman_id);
    const billIds = orders.map((o: any) => o?.bill_id);

    const [salesmanMap, billMap] = await Promise.all([
        fetchUserFullNamesById(client, salesmanIds),
        fetchBillInvoicesById(client, billIds),
    ]);

    return orders.map((o: any) => {
        const sid = Number(o?.salesman_id);
        const bid = Number(o?.bill_id);
        const resolvedSalesman = Number.isInteger(sid) && sid > 0 ? salesmanMap.get(sid) : undefined;
        const resolvedBillInv = Number.isInteger(bid) && bid > 0 ? billMap.get(bid) : undefined;
        return {
            ...o,
            salesman_name: resolvedSalesman || 'Unassigned',
            bill_invoice_number: resolvedBillInv || null,
        };
    });
}
