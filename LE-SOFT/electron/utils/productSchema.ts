import { isMissingSchemaError, toError } from './postgrestError';

export interface ProductCodeComponents {
    code: string;
    originCode: string;
    groupCode: string;
    batchCode: string;
    serial: number;
}

/**
 * Generates the next deterministic sequential SKU/model code for a product
 * by scanning existing `products.sku` rows matching `<ORIGIN>.<GROUP>.<BATCH>.%`,
 * avoiding reliance on non-existent `products.serial_number` / `products.origin_type` columns.
 */
export async function generateNextProductCode(
    client: any,
    product: { originType?: string },
    stockGroupId: number | null
): Promise<ProductCodeComponents> {
    if (!stockGroupId) {
        throw new Error('Stock group is required to generate the product model number.');
    }

    const originType = product.originType || 'LOCAL';
    let ruleToUse: any = null;

    const { data: rule, error: ruleError } = await client
        .from('product_model_rules')
        .select('*')
        .eq('origin_type', originType)
        .eq('stock_group_id', stockGroupId)
        .eq('is_active', true)
        .maybeSingle();

    if (ruleError && !isMissingSchemaError(ruleError)) {
        throw toError(ruleError, 'Failed to query product model rules.');
    }
    ruleToUse = rule;

    if (!ruleToUse) {
        const { data: groupData } = await client
            .from('stock_groups')
            .select('name')
            .eq('id', stockGroupId)
            .maybeSingle();

        const groupName = groupData?.name || 'GEN';
        const cleanedGroup = groupName.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().substring(0, 3) || 'GEN';
        const originCode = originType === 'IMPORTED' ? 'IMP' : 'LOC';

        ruleToUse = {
            origin_code: originCode,
            group_code: cleanedGroup.padEnd(3, 'X'),
            batch_sequence: 1,
            serial_padding: 4,
        };
    }

    const batchText = String(ruleToUse.batch_sequence || 1).padStart(2, '0');
    const prefix = `${ruleToUse.origin_code}.${ruleToUse.group_code}.${batchText}.`;

    const { data: existingRows, error: skuError } = await client
        .from('products')
        .select('sku')
        .eq('stock_group_id', stockGroupId)
        .ilike('sku', `${prefix}%`);

    if (skuError) {
        throw toError(skuError, 'Failed to read existing product SKUs.');
    }

    let maxSerial = 0;
    for (const row of existingRows || []) {
        const sku = typeof row?.sku === 'string' ? row.sku.trim() : '';
        if (!sku.toUpperCase().startsWith(prefix.toUpperCase())) continue;
        const suffix = sku.slice(prefix.length).trim();
        if (/^\d+$/.test(suffix)) {
            const parsed = Number(suffix);
            if (Number.isSafeInteger(parsed) && parsed > maxSerial) {
                maxSerial = parsed;
            }
        }
    }

    const serial = maxSerial + 1;
    const serialText = String(serial).padStart(Number(ruleToUse.serial_padding) || 4, '0');

    return {
        code: `${prefix}${serialText}`,
        originCode: ruleToUse.origin_code,
        groupCode: ruleToUse.group_code,
        batchCode: batchText,
        serial,
    };
}

/**
 * Executes an optional secondary PostgREST query that may target a table absent in
 * some deployments (e.g. `product_attribute_values`, `product_price_history`,
 * `damaged_goods`), returning an empty array when the schema lacks that relation.
 */
export async function safeOptionalListQuery<T = any>(
    queryPromise: Promise<{ data: T[] | null; error: any }>
): Promise<T[]> {
    try {
        const { data, error } = await queryPromise;
        if (error) {
            if (isMissingSchemaError(error)) return [];
            console.warn('[ProductSchema] Secondary query warning:', error.message || error);
            return [];
        }
        return data || [];
    } catch {
        return [];
    }
}
