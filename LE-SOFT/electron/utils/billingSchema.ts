import { isMissingSchemaError, toError } from './postgrestError';

export interface BillPayloadInput {
    subtotal?: number | string | null;
    discount_total?: number | string | null;
    price_adjustment?: number | string | null;
    installation_charge?: number | string | null;
    installation_note?: string | null;
    grand_total?: number | string | null;
    shipping?: {
        shipping_charge?: number | string | null;
    } | null;
}

function roundMoney(value: number): number {
    return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Probes whether the active PostgreSQL / PostgREST `bills` table exposes
 * `installation_charge` and `installation_note`.
 */
export async function billsSupportsInstallationColumns(client: any): Promise<boolean> {
    if (!client) return false;
    try {
        const { error } = await client
            .from('bills')
            .select('installation_charge,installation_note')
            .limit(1);
        if (!error) return true;
        if (isMissingSchemaError(error)) return false;
        return false;
    } catch {
        return false;
    }
}

/**
 * Validates billing monetary fields and constructs a schema-safe `bills` payload.
 * - Zero / empty installation metadata is omitted so standard bills succeed cleanly
 *   even when TrueNAS `bills` lacks `installation_charge` / `installation_note`.
 * - Non-zero `installation_charge` or non-empty `installation_note` is NEVER
 *   silently dropped or merged into `price_adjustment`: if the target schema
 *   lacks those columns, an actionable Error is thrown before persisting.
 */
export async function buildSchemaSafeBillFields(
    client: any,
    billData: BillPayloadInput
): Promise<{
    subtotal: number;
    discount_total: number;
    price_adjustment?: number;
    installation_charge?: number;
    installation_note?: string;
    grand_total: number;
}> {
    const subtotalNum = Number(billData?.subtotal ?? 0);
    const discountNum = Number(billData?.discount_total ?? 0);
    const adjNum = Number(billData?.price_adjustment ?? 0);
    const instNum = Number(billData?.installation_charge ?? 0);
    const instNote = typeof billData?.installation_note === 'string' ? billData.installation_note.trim() : '';
    const shippingNum = Number(billData?.shipping?.shipping_charge ?? 0);
    const grandNum = Number(billData?.grand_total ?? 0);

    if (![subtotalNum, discountNum, adjNum, instNum, shippingNum, grandNum].every(Number.isFinite)) {
        throw new Error('Bill monetary values must be finite numbers.');
    }
    if (subtotalNum < 0 || discountNum < 0 || instNum < 0 || shippingNum < 0 || grandNum < 0) {
        throw new Error('Bill amounts cannot be negative.');
    }

    const expectedWithoutShipping = roundMoney(subtotalNum - discountNum + instNum + adjNum);
    const expectedWithShipping = roundMoney(expectedWithoutShipping + shippingNum);
    if (
        Math.abs(grandNum - expectedWithShipping) > 0.05 &&
        Math.abs(grandNum - expectedWithoutShipping) > 0.05
    ) {
        throw new Error(
            `Bill total mismatch: expected ${expectedWithShipping} (or ${expectedWithoutShipping} excl. shipping), received ${grandNum}.`
        );
    }

    const hasNonDefaultInstallation = Math.abs(instNum) > 0 || instNote.length > 0;
    const fields: {
        subtotal: number;
        discount_total: number;
        price_adjustment?: number;
        installation_charge?: number;
        installation_note?: string;
        grand_total: number;
    } = {
        subtotal: roundMoney(subtotalNum),
        discount_total: roundMoney(discountNum),
        grand_total: roundMoney(grandNum),
    };

    if (billData?.price_adjustment !== undefined) {
        fields.price_adjustment = roundMoney(adjNum);
    }

    if (hasNonDefaultInstallation) {
        const supported = await billsSupportsInstallationColumns(client);
        if (!supported) {
            throw toError(
                {
                    code: 'PGRST204',
                    message:
                        'Cannot save installation charge or installation note: the active database bills table lacks installation_charge / installation_note columns. Apply the pending bills installation columns migration first.',
                },
                'Installation columns unsupported on active bills table.'
            );
        }
        fields.installation_charge = roundMoney(instNum);
        fields.installation_note = instNote;
    }

    return fields;
}
