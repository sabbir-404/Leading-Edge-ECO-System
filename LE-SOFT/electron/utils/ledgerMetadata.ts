/**
 * Persists optional ledger UI fields (`storeName`, `paymentMethod`) inside
 * `ledgers.notes` using structured tags when those columns are not present
 * in the active TrueNAS PostgreSQL `ledgers` table.
 */
export function buildLedgerNotesWithMetadata(
    notes: unknown,
    metadata: { storeName?: unknown; paymentMethod?: unknown }
): string {
    const base = typeof notes === 'string' ? notes.trim() : '';
    const storeName = typeof metadata.storeName === 'string' ? metadata.storeName.trim() : '';
    const paymentMethod = typeof metadata.paymentMethod === 'string' ? metadata.paymentMethod.trim() : '';

    const tags: string[] = [];
    if (storeName && !base.includes(`[Store: ${storeName}]`)) {
        tags.push(`[Store: ${storeName}]`);
    }
    if (paymentMethod && !base.includes(`[Payment Method: ${paymentMethod}]`)) {
        tags.push(`[Payment Method: ${paymentMethod}]`);
    }

    if (tags.length === 0) return base;
    return base ? `${base}\n${tags.join(' ')}` : tags.join(' ');
}

export function parseLedgerMetadataFromNotes(notes: unknown): {
    store_name: string;
    payment_method: string;
} {
    const text = typeof notes === 'string' ? notes : '';
    const storeMatch = text.match(/\[Store:\s*([^\]]+)\]/);
    const paymentMatch = text.match(/\[Payment Method:\s*([^\]]+)\]/);
    return {
        store_name: storeMatch ? storeMatch[1].trim() : '',
        payment_method: paymentMatch ? paymentMatch[1].trim() : '',
    };
}
