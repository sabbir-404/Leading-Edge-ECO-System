/**
 * Preserves `null` (pending designer / unpriced) and legitimate `0` monetary values
 * cleanly without `|| 0` coercion.
 */
export function preserveNullablePrice(value: unknown): number | null {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string' && value.trim() === '') return null;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) return null;
    return Math.round((parsed + Number.EPSILON) * 100) / 100;
}
