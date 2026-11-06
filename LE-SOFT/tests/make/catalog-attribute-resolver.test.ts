import { describe, expect, it } from 'vitest';
import { isMissingOptionalProductAttributeLinkError, mergeLinkedProductAttributes } from '../../electron/services/make/CatalogAttributeResolver';

describe('catalog attribute resolution across requestion, place-order, and legacy products', () => {
  it('recognizes only missing compatibility link tables for legacy catalog fallback', () => {
    expect(isMissingOptionalProductAttributeLinkError({ code: '42P01', message: 'relation does not exist' })).toBe(true);
    expect(isMissingOptionalProductAttributeLinkError({ code: 'PGRST205', message: "Could not find the table 'public.make_product_size_links' in the schema cache" })).toBe(true);
    expect(isMissingOptionalProductAttributeLinkError({ code: '42501', message: 'permission denied' })).toBe(false);
    expect(isMissingOptionalProductAttributeLinkError({ code: 'PGRST204', message: "Could not find the 'size_id' column" })).toBe(false);
  });

  it('merges normalized global links with legacy product-owned attributes', () => {
    const products: any[] = [
      { id: 10, specifications: [], sizes: [], colors: [] },
      { id: 11, specifications: [{ id: 501, spec_name: 'Polished teak' }], sizes: [], colors: [] }
    ];

    const result = mergeLinkedProductAttributes(products, {
      specifications: [
        { product_id: 10, spec: { id: 101, spec_name: 'Solid hardwood' } },
        { product_id: 11, spec: [{ id: 102, spec_name: 'Polished teak' }] }
      ],
      sizes: [{ product_id: 10, size: { id: 201, size_label: '1800 × 900 × 750 mm' } }],
      colors: [{ product_id: 10, color: { id: 301, color_name: 'Walnut', color_code: '#684321' } }]
    });

    expect(result[0].specifications).toEqual([{ id: 101, spec_name: 'Solid hardwood' }]);
    expect(result[0].sizes).toEqual([{ id: 201, size_label: '1800 × 900 × 750 mm' }]);
    expect(result[0].colors).toEqual([{ id: 301, color_name: 'Walnut', color_code: '#684321' }]);
    expect(result[1].specifications).toEqual([{ id: 501, spec_name: 'Polished teak' }]);
  });

  it('ignores empty links and deduplicates repeated linked values', () => {
    const products: any[] = [{ id: 20, specifications: null, sizes: [], colors: [] }];
    const result = mergeLinkedProductAttributes(products, {
      specifications: [
        { product_id: 20, spec: { id: 1, spec_name: 'Matte finish' } },
        { product_id: 20, spec: { id: 2, spec_name: ' matte finish ' } },
        { product_id: 20, spec: null }
      ]
    });

    expect(result[0].specifications).toEqual([{ id: 1, spec_name: 'Matte finish' }]);
    expect(result[0].sizes).toEqual([]);
    expect(result[0].colors).toEqual([]);
  });
});
