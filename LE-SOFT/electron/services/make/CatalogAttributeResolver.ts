type AttributeRelation = 'specifications' | 'sizes' | 'colors';

type LinkedAttributeRows = {
    specifications?: Array<{ product_id: number | string; spec?: any | any[] | null }>;
    sizes?: Array<{ product_id: number | string; size?: any | any[] | null }>;
    colors?: Array<{ product_id: number | string; color?: any | any[] | null }>;
};

const VALUE_COLUMN: Record<AttributeRelation, string> = {
    specifications: 'spec_name',
    sizes: 'size_label',
    colors: 'color_name'
};

/** True only for an absent compatibility link table, not auth/query failures. */
export function isMissingOptionalProductAttributeLinkError(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const candidate = error as { code?: unknown; message?: unknown };
    const code = String(candidate.code || '');
    const message = String(candidate.message || '');
    return code === '42P01' || code === 'PGRST205' ||
        /(?:relation|table).*does not exist|could not find the table .*schema cache/i.test(message);
}

/** Merge normalized global-attribute links into legacy product-owned rows. */
export function mergeLinkedProductAttributes<T extends Record<string, any>>(
    products: T[],
    linkedRows: LinkedAttributeRows
): T[] {
    const linkedByProduct: Record<AttributeRelation, Map<number, any[]>> = {
        specifications: new Map(),
        sizes: new Map(),
        colors: new Map()
    };

    const groupLinks = (relation: AttributeRelation, rows: Array<{ product_id: number | string; [key: string]: any }> = []) => {
        const relationKey = relation === 'specifications' ? 'spec' : relation === 'sizes' ? 'size' : 'color';
        for (const link of rows || []) {
            const linked = Array.isArray(link[relationKey]) ? link[relationKey][0] : link[relationKey];
            if (!linked) continue;
            const productId = Number(link.product_id);
            const list = linkedByProduct[relation].get(productId) || [];
            list.push(linked);
            linkedByProduct[relation].set(productId, list);
        }
    };

    groupLinks('specifications', linkedRows.specifications);
    groupLinks('sizes', linkedRows.sizes);
    groupLinks('colors', linkedRows.colors);

    const appendUnique = (current: any[], additions: any[], label: string) => {
        for (const row of additions) {
            if (!row) continue;
            const value = String(row[label] || '').trim().toLowerCase();
            const duplicate = current.some(existing =>
                String(existing?.id) === String(row.id) ||
                (value && String(existing?.[label] || '').trim().toLowerCase() === value)
            );
            if (!duplicate) current.push(row);
        }
        return current;
    };

    for (const product of products) {
        const productId = Number(product.id);
        const mutableProduct = product as Record<AttributeRelation, any[]>;
        for (const relation of ['specifications', 'sizes', 'colors'] as const) {
            const current = Array.isArray(mutableProduct[relation]) ? mutableProduct[relation] : [];
            mutableProduct[relation] = appendUnique(current, linkedByProduct[relation].get(productId) || [], VALUE_COLUMN[relation]);
        }
    }
    return products;
}
