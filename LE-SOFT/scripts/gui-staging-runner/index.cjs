const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { Pool } = require('pg');

const ROOT_DIR = path.resolve(__dirname, '../..');
const SCREENSHOTS_DIR = path.join(ROOT_DIR, 'release', 'gui_screenshots');
const ARTIFACT_DIR = 'C:\\Users\\sabbi\\.gemini\\antigravity\\brain\\8e3c2d51-150f-4dac-b27b-9780ad083cc0\\gui_screenshots';

fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

const pool = new Pool({
    connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/lesoft_staging',
    max: 10
});

async function captureScreenshot(win, filename, description) {
    console.log(`[Screenshot Capture]: Capturing ${filename} (${description})...`);
    // Wait for animations / rendering to settle
    await new Promise(r => setTimeout(r, 800));
    const image = await win.webContents.capturePage();
    const pngBuffer = image.toPNG();
    const dest1 = path.join(SCREENSHOTS_DIR, filename);
    const dest2 = path.join(ARTIFACT_DIR, filename);
    fs.writeFileSync(dest1, pngBuffer);
    fs.writeFileSync(dest2, pngBuffer);
    console.log(`[Screenshot Saved]: ${filename} (${pngBuffer.length} bytes)`);
}

async function start() {
    console.log('[Runner]: Connecting pool to staging PostgreSQL on 127.0.0.1:54322/lesoft_staging');

    // Register auxiliary IPC handlers to eliminate renderer errors
    ipcMain.handle('check-license', async () => ({ valid: true, licensed: true, status: 'active', tier: 'enterprise' }));
    ipcMain.handle('set-theme', async () => true);
    ipcMain.handle('preload-cache', async () => true);
    ipcMain.handle('get-notifications', async () => []);
    ipcMain.handle('report-client-error', async () => true);
    ipcMain.handle('get-user-profile', async () => ({ id: 'admin-1', username: 'admin', role: 'superadmin' }));
    ipcMain.handle('get-active-connection-tier', async () => 'local');
    ipcMain.handle('get-system-settings', async () => ({}));
    ipcMain.handle('pick-image', async () => null);

    // Register MAKE IPC handlers
    ipcMain.handle('make-get-catalog-products', async (_e, { search, activeOnly } = {}) => {
        let query = `
            SELECT 
                p.id, p.product_code, p.product_name, p.category_id, p.category,
                p.description, p.main_image, p.blueprint_url, p.product_drawing_url,
                p.size_id, p.cost_price, p.sale_price, p.max_discount_type, p.max_discount_value,
                p.is_active,
                s.id as s_id, s.size_label, s.length, s.width, s.height, s.diameter, s.unit,
                spec.id as spec_id, spec.spec_code, spec.spec_name, spec.spec_details
            FROM make_products p
            LEFT JOIN make_product_size_links sl ON p.id = sl.product_id
            LEFT JOIN make_product_sizes s ON sl.size_id = s.id
            LEFT JOIN make_product_specification_links specl ON p.id = specl.product_id
            LEFT JOIN make_product_specifications spec ON specl.spec_id = spec.id
            WHERE 1=1
        `;
        const params = [];
        if (activeOnly) {
            query += ' AND p.is_active = true';
        }
        if (search) {
            params.push(`%${search}%`);
            query += ` AND (p.product_name ILIKE $${params.length} OR p.product_code ILIKE $${params.length})`;
        }
        query += ' ORDER BY p.id ASC;';

        const res = await pool.query(query, params);
        const map = new Map();

        for (const row of res.rows) {
            if (!map.has(row.id)) {
                map.set(row.id, {
                    id: Number(row.id),
                    product_code: row.product_code,
                    product_name: row.product_name,
                    category_id: row.category_id ? Number(row.category_id) : null,
                    category: row.category,
                    description: row.description,
                    main_image: row.main_image,
                    blueprint_url: row.blueprint_url,
                    product_drawing_url: row.product_drawing_url,
                    size_id: row.size_id ? Number(row.size_id) : null,
                    size_label: row.size_label,
                    size: row.s_id ? {
                        id: Number(row.s_id),
                        size_label: row.size_label,
                        length: row.length,
                        width: row.width,
                        height: row.height,
                        diameter: row.diameter,
                        unit: row.unit,
                        is_active: true
                    } : null,
                    cost_price: row.cost_price !== null ? Number(row.cost_price) : null,
                    sale_price: row.sale_price !== null ? Number(row.sale_price) : null,
                    max_discount_type: row.max_discount_type,
                    max_discount_value: row.max_discount_value !== null ? Number(row.max_discount_value) : null,
                    is_active: row.is_active,
                    purchased_count: 0,
                    specifications: [],
                    sizes: row.s_id ? [{
                        id: Number(row.s_id),
                        size_label: row.size_label,
                        length: row.length,
                        width: row.width,
                        height: row.height,
                        diameter: row.diameter,
                        unit: row.unit,
                        is_active: true
                    }] : [],
                    colors: []
                });
            }
            const prod = map.get(row.id);
            if (row.spec_id && !prod.specifications.some(sp => sp.id === Number(row.spec_id))) {
                prod.specifications.push({
                    id: Number(row.spec_id),
                    spec_code: row.spec_code,
                    spec_name: row.spec_name,
                    spec_details: row.spec_details,
                    is_active: true
                });
            }
        }
        return Array.from(map.values());
    });

    ipcMain.handle('make-get-global-attributes', async () => {
        const [cats, specs, sizes, colors] = await Promise.all([
            pool.query('SELECT * FROM make_product_categories ORDER BY id ASC'),
            pool.query('SELECT * FROM make_product_specifications ORDER BY id ASC'),
            pool.query('SELECT * FROM make_product_sizes ORDER BY id ASC'),
            pool.query('SELECT * FROM make_product_colors ORDER BY id ASC')
        ]);
        return {
            categories: cats.rows.map(r => ({ ...r, id: Number(r.id) })),
            specs: specs.rows.map(r => ({ ...r, id: Number(r.id) })),
            sizes: sizes.rows.map(r => ({ ...r, id: Number(r.id) })),
            colors: colors.rows.map(r => ({ ...r, id: Number(r.id) }))
        };
    });

    ipcMain.handle('make-get-product-purchase-history', async (_e, productId) => {
        const p = await pool.query('SELECT id, product_code, product_name FROM make_products WHERE id = $1', [productId]);
        const prod = p.rows[0] || {};
        return {
            productId: Number(productId),
            productName: prod.product_name || '',
            productCode: prod.product_code || '',
            totalQuantity: 0,
            orderCount: 0,
            totalRevenue: 0,
            history: []
        };
    });

    ipcMain.handle('get-make-orders', async () => {
        const ordersRes = await pool.query('SELECT * FROM make_orders ORDER BY id DESC');
        const itemsRes = await pool.query('SELECT * FROM make_order_items ORDER BY id ASC');
        const itemsByOrder = new Map();
        for (const it of itemsRes.rows) {
            const oid = Number(it.order_id);
            if (!itemsByOrder.has(oid)) itemsByOrder.set(oid, []);
            itemsByOrder.get(oid).push({
                ...it,
                id: Number(it.id),
                order_id: oid,
                product_id: Number(it.product_id),
                quantity: Number(it.quantity || 1),
                item_cost_price: it.item_cost_price !== null ? Number(it.item_cost_price) : null,
                item_sale_price: it.item_sale_price !== null ? Number(it.item_sale_price) : null,
                final_item_price: it.final_item_price !== null ? Number(it.final_item_price) : null
            });
        }

        return ordersRes.rows.map(o => ({
            ...o,
            id: Number(o.id),
            cost_price: o.cost_price !== null ? Number(o.cost_price) : null,
            sale_price: o.sale_price !== null ? Number(o.sale_price) : null,
            final_price: o.final_price !== null ? Number(o.final_price) : null,
            money_received: o.money_received !== null ? Number(o.money_received) : null,
            amount_due: o.amount_due !== null ? Number(o.amount_due) : null,
            items: itemsByOrder.get(Number(o.id)) || []
        }));
    });

    ipcMain.handle('get-make-order-updates', async () => []);
    ipcMain.handle('get-make-furniture-names', async () => {
        const res = await pool.query('SELECT DISTINCT product_name FROM make_products ORDER BY product_name ASC');
        return res.rows.map(r => r.product_name);
    });

    // Create main verification window
    const win = new BrowserWindow({
        width: 1440,
        height: 960,
        show: true,
        webPreferences: {
            preload: path.join(ROOT_DIR, 'core', 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    // Load app and initialize state
    const indexUrl = `file://${path.join(ROOT_DIR, 'resource', 'index.html').replace(/\\/g, '/')}`;
    console.log(`[Runner]: Loading URL ${indexUrl}`);
    await win.loadURL(indexUrl);

    // Seed localStorage credentials and permissions
    await win.webContents.executeJavaScript(`
        localStorage.setItem('user_role', 'superadmin');
        localStorage.setItem('user_id', 'admin-1');
        localStorage.setItem('user_name', 'Administrator');
        localStorage.setItem('user_email', 'admin@leadingedge.com.bd');
        localStorage.setItem('user_permissions', JSON.stringify({
            can_view_cost_price: true,
            can_view_sale_price: true,
            can_modify_all: true,
            is_admin: true,
            can_manage_make_catalog: true
        }));
        window.location.hash = '#/make/products';
    `);

    console.log('[Runner]: Initialized user credentials and navigated to #/make/products');
    await new Promise(r => setTimeout(r, 2500));

    // SCENARIO 1: Full Catalog Overview (72 Items)
    await captureScreenshot(win, '01_make_catalog_overview.png', 'Full MAKE Catalog (72 Items)');

    // SCENARIO 2: Search by Code '1100'
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, '1100');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '02_make_search_code_1100.png', 'Search by Product Code 1100');

    // SCENARIO 3: Search by Code '2331' (Sale price BDT 14,670, Cost price Not set)
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, '2331');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '03_make_search_code_2331.png', 'Search by Product Code 2331 (Pricing Anomaly)');

    // SCENARIO 4: Search by Name 'Table Frame'
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, 'Table Frame');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '04_make_search_name_table_frame.png', 'Search by Name Table Frame');

    // Clear search and switch to Global Attributes Library to showcase all 6 categories
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, '');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 600));

    // Click 'Global Attributes Library' button
    await win.webContents.executeJavaScript(`
        (() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const attrBtn = buttons.find(b => b.textContent && b.textContent.includes('Global Attributes Library'));
            if (attrBtn) attrBtn.click();
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));

    // SCENARIOS 5-10: The 6 Categories
    const categoriesToVerify = [
        { name: '2 Person Workstation', file: '05_category_2_person_workstation.png', desc: 'Category: 2 Person Workstation (12 items)' },
        { name: 'Executive Desk', file: '06_category_executive_desk.png', desc: 'Category: Executive Desk (32 items)' },
        { name: '4 Person Workstation', file: '07_category_4_person_workstation.png', desc: 'Category: 4 Person Workstation (12 items)' },
        { name: '6 Person Workstation', file: '08_category_6_person_workstation.png', desc: 'Category: 6 Person Workstation (4 items)' },
        { name: '3 Person Workstation', file: '09_category_3_person_workstation.png', desc: 'Category: 3 Person Workstation (8 items)' },
        { name: '8 Person Workstation', file: '10_category_8_person_workstation.png', desc: 'Category: 8 Person Workstation (4 items)' },
    ];

    for (const cat of categoriesToVerify) {
        await win.webContents.executeJavaScript(`
            (() => {
                const rows = Array.from(document.querySelectorAll('div, li, p, tr, h4, h3, span'));
                const match = rows.find(el => el.textContent && el.textContent.trim() === '${cat.name}');
                if (match && match.scrollIntoView) {
                    match.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            })();
        `);
        await new Promise(r => setTimeout(r, 600));
        await captureScreenshot(win, cat.file, cat.desc);
    }

    // Switch back to 'Products Catalog' view
    await win.webContents.executeJavaScript(`
        (() => {
            const buttons = Array.from(document.querySelectorAll('button'));
            const prodBtn = buttons.find(b => b.textContent && b.textContent.includes('Products Catalog'));
            if (prodBtn) prodBtn.click();
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));

    // SCENARIO 11: Product Details, Dimensions (mm) and Specifications
    // Select Product 1100
    await win.webContents.executeJavaScript(`
        (() => {
            const items = Array.from(document.querySelectorAll('div'));
            const prod1100 = items.find(el => el.textContent && el.textContent.includes('1100') && el.textContent.includes('Table Frame 50-4773'));
            if (prod1100) prod1100.click();
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '11_product_details_dimensions_spec.png', 'Product Details with mm Dimensions & Specs');

    // SCENARIO 12: Power Drain Distinction (Product 2300 or 2311 with "with Power Drain")
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, '2300');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await win.webContents.executeJavaScript(`
        (() => {
            const items = Array.from(document.querySelectorAll('div'));
            const prod2300 = items.find(el => el.textContent && el.textContent.includes('2300'));
            if (prod2300) prod2300.click();
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '12_power_drain_distinction.png', 'Power Drain Distinction (Code 2300 with Power Drain)');

    // SCENARIO 13: Standard Frame Distinction (Product 2329 or 1100 without Power Drain)
    await win.webContents.executeJavaScript(`
        (() => {
            const input = document.querySelector('input[placeholder*="Search"]');
            if (input) {
                const nativeInputValueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
                nativeInputValueSetter.call(input, '2329');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await win.webContents.executeJavaScript(`
        (() => {
            const items = Array.from(document.querySelectorAll('div'));
            const prod2329 = items.find(el => el.textContent && el.textContent.includes('2329'));
            if (prod2329) prod2329.click();
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '13_standard_frame_distinction.png', 'Standard Frame Distinction (Code 2329 Standard Desk Frame)');

    // SCENARIO 14: Product 2331 Quarantined Review State in Track Orders
    console.log('[Runner]: Navigating to #/make/track to verify Product 2331 pending review state...');
    await win.webContents.executeJavaScript(`window.location.hash = '#/make/track';`);
    await new Promise(r => setTimeout(r, 2000));
    await captureScreenshot(win, '14_product_2331_pricing_review.png', 'Product 2331 Pricing Review Quarantined Order');

    // SCENARIO 15: Unpriced 50-4772 Workflow (ORD-2026-2200 awaiting designer costing)
    await win.webContents.executeJavaScript(`
        (() => {
            const rows = Array.from(document.querySelectorAll('div, tr, li'));
            const ord2200 = rows.find(el => el.textContent && el.textContent.includes('ORD-2026-2200'));
            if (ord2200 && ord2200.scrollIntoView) {
                ord2200.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        })();
    `);
    await new Promise(r => setTimeout(r, 1000));
    await captureScreenshot(win, '15_unpriced_50_4772_designer_workflow.png', 'Unpriced 50-4772 Designer Costing Workflow');

    console.log('\n═══════════════════════════════════════════════════════════════════');
    console.log('ALL 15 GUI VERIFICATION SCREENSHOTS CAPTURED SUCCESSFULLY!');
    console.log('═══════════════════════════════════════════════════════════════════\n');

    await pool.end();
    win.close();
    app.quit();
}

app.whenReady().then(start).catch(err => {
    console.error('[Runner Fatal Error]:', err);
    if (pool) pool.end();
    app.quit();
    process.exit(1);
});
