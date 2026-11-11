/**
 * Real MAKE Application Staging Verification Script
 * 
 * Executes real application query workflows against the live staging database
 * (127.0.0.1:54322 / lesoft_staging).
 */

const { Client } = require('pg');

async function verifyMakeApplicationAgainstStaging() {
    console.log('═══════════════════════════════════════════════════════════════════');
    console.log('LE-SOFT 1.9.2 — REAL MAKE APPLICATION STAGING VERIFICATION');
    console.log('═══════════════════════════════════════════════════════════════════\n');

    const client = new Client({
        host: '127.0.0.1',
        port: 54322,
        user: 'postgres',
        password: 'postgres',
        database: 'lesoft_staging'
    });

    await client.connect();
    console.log('[Connection]: Connected to real PostgreSQL 17.6 at 127.0.0.1:54322/lesoft_staging\n');

    // 1. Fetch all products with relational joins as done by IPC handler
    const query = `
        SELECT 
            p.id,
            p.product_code,
            p.product_name,
            p.description,
            p.category,
            p.cost_price,
            p.sale_price,
            p.is_active,
            s.size_label,
            s.length,
            s.width,
            s.height,
            s.diameter,
            s.unit,
            spec.spec_name,
            spec.spec_details
        FROM public.make_products p
        LEFT JOIN public.make_product_size_links sl ON p.id = sl.product_id
        LEFT JOIN public.make_product_sizes s ON sl.size_id = s.id
        LEFT JOIN public.make_product_specification_links specl ON p.id = specl.product_id
        LEFT JOIN public.make_product_specifications spec ON specl.spec_id = spec.id
        WHERE p.is_active = true
        ORDER BY p.product_code ASC;
    `;

    const res = await client.query(query);
    const products = res.rows;
    console.log(`[Total Active Products Loaded]: ${products.length} (Expected: 72)`);
    if (products.length !== 72) {
        throw new Error(`Expected 72 products, found ${products.length}`);
    }

    // 2. Search by code / name
    console.log('\n--- Test 1: Product Search by Code & Name ---');
    const search1100 = products.filter(p => p.product_code.includes('1100') || p.product_name.toLowerCase().includes('1100'));
    console.log(`Search '1100': Found ${search1100.length} product(s) -> Code: ${search1100[0]?.product_code}, Name: "${search1100[0]?.product_name}"`);
    if (search1100.length !== 1 || search1100[0].product_code !== '1100') {
        throw new Error('Search by code 1100 failed');
    }

    const search2331 = products.filter(p => p.product_code.includes('2331'));
    console.log(`Search '2331': Found ${search2331.length} product(s) -> Code: ${search2331[0]?.product_code}, Sale: BDT ${search2331[0]?.sale_price}, Cost: ${search2331[0]?.cost_price}`);
    if (search2331.length !== 1 || search2331[0].product_code !== '2331') {
        throw new Error('Search by code 2331 failed');
    }

    // 3. Category filters
    console.log('\n--- Test 2: Category Filters ---');
    const categoriesRes = await client.query('SELECT name FROM public.make_product_categories ORDER BY id');
    const categories = categoriesRes.rows.map(r => r.name);
    console.log('Categories in Staging DB:', categories);

    for (const cat of categories) {
        const catProducts = products.filter(p => p.category === cat);
        console.log(`Category "${cat}": ${catProducts.length} product(s)`);
        if (catProducts.length === 0) {
            throw new Error(`Category "${cat}" has zero products!`);
        }
    }

    // 4. Metric dimensions (mm)
    console.log('\n--- Test 3: Metric Dimensions (mm) Verification ---');
    const missingDims = products.filter(p => !p.size_label || p.unit !== 'mm' || p.height === null);
    if (missingDims.length > 0) {
        throw new Error(`Found ${missingDims.length} products with invalid dimensions`);
    }
    console.log(`[Dimensions Check]: All 72 products have valid standard metric dimensions in millimeters (unit = 'mm').`);
    console.log(`Sample Dimension (Code 1100): ${products[0].size_label} [L=${products[0].length}mm, W=${products[0].width}mm, H=${products[0].height}mm]`);

    // 5. Shared Specification
    console.log('\n--- Test 4: Specifications Verification ---');
    const missingSpecs = products.filter(p => !p.spec_name || !p.spec_details);
    if (missingSpecs.length > 0) {
        throw new Error(`Found ${missingSpecs.length} products without linked specification`);
    }
    console.log(`[Specifications Check]: All 72 products linked to specification: "${products[0].spec_name}"`);
    console.log(`Details preview: "${products[0].spec_details.slice(0, 75)}..."`);

    // 6. Power Drain vs Standard Distinction
    console.log('\n--- Test 5: Power Drain vs Standard Frame Models ---');
    const powerDrainProducts = products.filter(p =>
        (p.description || '').toLowerCase().includes('power drain') ||
        (p.product_name || '').toLowerCase().includes('power drain')
    );
    const standardProducts = products.filter(p =>
        !(p.description || '').toLowerCase().includes('power drain') &&
        !(p.product_name || '').toLowerCase().includes('power drain')
    );
    console.log(`Power Drain Models: ${powerDrainProducts.length} products`);
    console.log(`Standard Models:    ${standardProducts.length} products`);
    if (powerDrainProducts.length === 0 || standardProducts.length === 0) {
        throw new Error('Power drain distinction check failed');
    }

    // 7. Unpriced 50-4772 Series (2200-2217)
    console.log('\n--- Test 6: Unpriced 50-4772 Series (Codes 2200-2217) ---');
    const unpricedSeries = products.filter(p => parseInt(p.product_code, 10) >= 2200 && parseInt(p.product_code, 10) <= 2217);
    console.log(`Found ${unpricedSeries.length} products in unpriced range 2200-2217`);
    const allNull = unpricedSeries.every(p => p.cost_price === null && p.sale_price === null);
    if (!allNull || unpricedSeries.length !== 18) {
        throw new Error('Unpriced 50-4772 series integrity check failed: expected all 18 products to have NULL cost and sale prices');
    }
    console.log('[Unpriced Check]: CONFIRMED. All 18 products in 2200-2217 have NULL cost and sale prices. Zero arbitrary prices invented.');

    // 8. Product 2331 Pricing Review Gate
    console.log('\n--- Test 7: Product 2331 Pricing Anomaly Quarantine ---');
    const p2331 = products.find(p => p.product_code === '2331');
    if (!p2331) throw new Error('Product 2331 not found');
    console.log(`Product 2331: Name="${p2331.product_name}", Category="${p2331.category}", Cost=${p2331.cost_price}, Sale=BDT ${p2331.sale_price}`);
    if (p2331.cost_price !== null) {
        throw new Error(`Product 2331 cost price is not NULL: ${p2331.cost_price}`);
    }
    if (Number(p2331.sale_price) !== 14670) {
        throw new Error(`Product 2331 sale price mismatch: ${p2331.sale_price}`);
    }
    console.log('[Product 2331 Check]: CONFIRMED. Cost price is strictly NULL (quarantined). Sale price is BDT 14,670.00.');

    await client.end();
    console.log('\n═══════════════════════════════════════════════════════════════════');
    console.log('REAL MAKE APPLICATION STAGING VERIFICATION PASSED (7/7 CHECKS)');
    console.log('═══════════════════════════════════════════════════════════════════\n');
}

verifyMakeApplicationAgainstStaging().catch(err => {
    console.error('[FATAL]:', err);
    process.exit(1);
});

