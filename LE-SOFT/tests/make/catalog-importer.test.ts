import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MakeCatalogImporter, parseDimensions, extractCellValue, maskCredentials } from '../../scripts/import-make-catalog.cjs';

const MAKE_WORKBOOK_DIR = process.env.LE_MAKE_DATA_DIR || path.resolve(__dirname, '../../MAKE-module-data');
const hasMakeWorkbookFixtures = fs.existsSync(MAKE_WORKBOOK_DIR);

class MockStagingDatabaseClient {
    public __mockEnvironment = {
        db_name: 'lesoft_staging',
        session_user: 'staging_admin',
        server_ip: '127.0.0.1',
        server_port: 5432,
        pg_version: 'PostgreSQL 15.4'
    };

    public categories: any[] = [];
    public sizes: any[] = [];
    public specifications: any[] = [];
    public products: any[] = [];
    public categoryLinks: any[] = [];
    public sizeLinks: any[] = [];
    public specLinks: any[] = [];
    public productOwnedSpecs: any[] = [];

    async getCategoryByName(name: string) {
        return this.categories.find(c => c.name.toLowerCase() === name.toLowerCase()) || null;
    }
    async insertCategory(cat: any) {
        const id = this.categories.length + 1;
        const record = { id, ...cat };
        this.categories.push(record);
        return record;
    }

    async getSizeByLabel(label: string) {
        return this.sizes.find(s => s.size_label === label) || null;
    }
    async insertSize(size: any) {
        const id = this.sizes.length + 1;
        const record = { id, ...size };
        this.sizes.push(record);
        return record;
    }

    async getSpecificationByName(name: string) {
        return this.specifications.find(s => s.spec_name === name) || null;
    }
    async insertSpecification(spec: any) {
        const id = this.specifications.length + 1;
        const record = { id, ...spec };
        this.specifications.push(record);
        return record;
    }

    async getProductByCode(code: string) {
        return this.products.find(p => p.product_code === code) || null;
    }
    async insertProduct(prod: any) {
        const id = this.products.length + 1;
        const record = { id, ...prod };
        this.products.push(record);
        return record;
    }

    async linkProductCategory(productId: number, categoryId: number) {
        this.categoryLinks.push({ product_id: productId, category_id: categoryId });
    }
    async linkProductSize(productId: number, sizeId: number) {
        this.sizeLinks.push({ product_id: productId, size_id: sizeId });
    }
    async linkProductSpecification(productId: number, specId: number) {
        this.specLinks.push({ product_id: productId, spec_id: specId });
    }
    async insertProductOwnedSpec(productId: number, spec: any) {
        this.productOwnedSpecs.push({ product_id: productId, ...spec });
    }
}

describe('MAKE Catalog Importer & Dimension Parser', () => {
    it('parses standard 3D dimensions (L x W x H mm) accurately', () => {
        const dim1 = parseDimensions('1150 x 1150  x 725 mm');
        expect(dim1).not.toBeNull();
        expect(dim1.length).toBe(1150);
        expect(dim1.width).toBe(1150);
        expect(dim1.height).toBe(725);
        expect(dim1.unit).toBe('mm');
        expect(dim1.parsed).toBe(true);

        const dim2 = parseDimensions('4750 x 550 x 725 mm');
        expect(dim2.length).toBe(4750);
        expect(dim2.width).toBe(550);
        expect(dim2.height).toBe(725);
        expect(dim2.unit).toBe('mm');
    });

    it('parses round dimensions with diameter', () => {
        const round = parseDimensions('Dia 1200 x 725 mm');
        expect(round).not.toBeNull();
        expect(round.diameter).toBe(1200);
        expect(round.height).toBe(725);
        expect(round.unit).toBe('mm');
        expect(round.parsed).toBe(true);
    });

    it('gracefully handles missing or unparseable dimensions', () => {
        expect(parseDimensions(null)).toBeNull();
        expect(parseDimensions('')).toBeNull();
        const invalid = parseDimensions('custom-size-not-dimensions');
        expect(invalid.parsed).toBe(false);
    });

    it('extracts values from formula objects and raw strings', () => {
        expect(extractCellValue('Plain Text')).toBe('Plain Text');
        expect(extractCellValue(1234)).toBe(1234);
        expect(extractCellValue({ formula: 'A2+1', result: 1101 })).toBe(1101);
        expect(extractCellValue({ text: 'Rich Text' })).toBe('Rich Text');
        expect(extractCellValue(null)).toBeNull();
    });

    it('strictly forbids database writes against production targets and masks credentials', () => {
        const importer = new MakeCatalogImporter({ dryRun: false });
        expect(() => importer.assertNonProductionTarget('https://portal.leadingedge.com.bd/api')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('postgresql://postgres:secretpass@db.lenas.me:5432/lesoft')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('https://production-cluster.supabase.co')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('postgresql://postgres@127.0.0.1:54322/staging')).not.toThrow();

        // Verify credential masking
        const masked = maskCredentials('postgresql://user:SuperSecret123@aws-0.pooler.supabase.com:5432/postgres');
        expect(masked).not.toContain('SuperSecret123');
        expect(masked).toContain('********');
    });

    it.skipIf(!hasMakeWorkbookFixtures)('runs a complete dry-run on MAKE-module-data without any database mutations [requires local MAKE-module-data fixtures]', async () => {
        const importer = new MakeCatalogImporter({
            dryRun: true,
            targetEnv: 'staging'
        });

        const report = await importer.execute();
        expect(report.status).toBe('DRY_RUN_SUCCESS');
        expect(report.isDryRun).toBe(true);
        expect(report.workbooks.length).toBe(2);
        expect(report.extractedRecords.length).toBe(72);

        // Verify planned categories (exactly 6 categories)
        expect(report.plannedInserts.categories.length).toBe(6);
        const catNames = report.plannedInserts.categories.map((c: any) => c.name);
        expect(catNames).toContain('2 Person Workstation');
        expect(catNames).toContain('Executive Desk');
        expect(catNames).toContain('4 Person Workstation');
        expect(catNames).toContain('6 Person Workstation');
        expect(catNames).toContain('3 Person Workstation');
        expect(catNames).toContain('8 Person Workstation');

        // Verify planned sizes (exactly 18 unique dimensions)
        expect(report.plannedInserts.sizes.length).toBe(18);

        // Verify validation findings
        expect(report.validationErrors.length).toBe(0);
        expect(report.validationWarnings.length).toBe(19);

        // 18 unpriced items from 50-4772
        const unpriced = report.validationWarnings.filter((w: any) => w.reason.includes('Unpriced item'));
        expect(unpriced.length).toBe(18);

        // Product 2331 unverified source cost anomaly handled safely (cost null, requires_pricing_review true)
        const prod2331 = report.plannedInserts.products.find((p: any) => p.product_code === '2331');
        expect(prod2331).toBeDefined();
        expect(prod2331.cost_price).toBeNull(); // Not imported as approved price
        expect(prod2331.raw_cost_preserved).toBe(104850); // Preserved in audit
        expect(prod2331.requires_pricing_review).toBe(true);
        expect(prod2331.pricing_review_metadata.pricing_review_status).toBe('PENDING_APPROVAL');

        // Zero writes
        expect(report.executionSummary.databaseWritesCommitted).toBe(0);
    });

    it.skipIf(!hasMakeWorkbookFixtures)('executes live staging import with safe conflict handling and verifies idempotency [requires local MAKE-module-data fixtures]', async () => {
        const mockDb = new MockStagingDatabaseClient();
        const importer = new MakeCatalogImporter({
            dryRun: false,
            dbClient: mockDb,
            targetEnv: 'staging'
        });

        // ── FIRST EXECUTION: Initial Import ──────────────────────────────────
        const firstReport = await importer.execute();
        expect(firstReport.status).toBe('COMPLETED');
        expect(firstReport.stagingEnvironmentIdentity.database).toBe('lesoft_staging');
        expect(firstReport.executionSummary.categoriesInserted).toBe(6);
        expect(firstReport.executionSummary.sizesInserted).toBe(18);
        expect(firstReport.executionSummary.specificationsInserted).toBe(1);
        expect(firstReport.executionSummary.productsInserted).toBe(72);
        expect(firstReport.executionSummary.productsSkipped).toBe(0);
        expect(firstReport.executionSummary.productsQuarantined).toBe(0);

        // Verify populated collections
        expect(mockDb.categories.length).toBe(6);
        expect(mockDb.sizes.length).toBe(18);
        expect(mockDb.products.length).toBe(72);
        expect(mockDb.categoryLinks.length).toBe(72);
        expect(mockDb.sizeLinks.length).toBe(72);
        expect(mockDb.specLinks.length).toBe(72);
        expect(mockDb.productOwnedSpecs.length).toBe(72);

        // Verify Product 2331 in mock database
        const p2331 = mockDb.products.find(p => p.product_code === '2331');
        expect(p2331).toBeDefined();
        expect(p2331.cost_price).toBeNull();
        expect(p2331.sale_price).toBe(14670);

        // Verify unpriced 50-4772 in mock database (e.g. 2200)
        const p2200 = mockDb.products.find(p => p.product_code === '2200');
        expect(p2200).toBeDefined();
        expect(p2200.cost_price).toBeNull();
        expect(p2200.sale_price).toBeNull();

        // ── SECOND EXECUTION: Idempotency Verification ───────────────────────
        const secondImporter = new MakeCatalogImporter({
            dryRun: false,
            dbClient: mockDb,
            targetEnv: 'staging'
        });
        const secondReport = await secondImporter.execute();

        expect(secondReport.status).toBe('COMPLETED');
        // Idempotency: 0 duplicates created, all 72 skipped/preserved
        expect(secondReport.executionSummary.productsInserted).toBe(0);
        expect(secondReport.executionSummary.categoriesInserted).toBe(0);
        expect(secondReport.executionSummary.sizesInserted).toBe(0);
        expect(secondReport.executionSummary.productsSkipped).toBe(72);
        expect(secondReport.executionSummary.productsQuarantined).toBe(0);
        expect(mockDb.products.length).toBe(72); // Exactly 72 products, no duplicates!
    });

    it.skipIf(!hasMakeWorkbookFixtures)('quarantines conflicting product records instead of silently overwriting them [requires local MAKE-module-data fixtures]', async () => {
        const mockDb = new MockStagingDatabaseClient();
        // Seed an existing product with a manual price override and modified name
        mockDb.products.push({
            id: 999,
            product_code: '1100',
            product_name: 'Manually Modified Desk Frame',
            cost_price: 9999.00, // Differs from Excel 6250.00
            sale_price: 15000.00,
            is_active: true
        });

        const importer = new MakeCatalogImporter({
            dryRun: false,
            dbClient: mockDb,
            targetEnv: 'staging'
        });

        const report = await importer.execute();
        expect(report.executionSummary.productsQuarantined).toBe(1);
        expect(report.quarantinedProducts.length).toBe(1);
        expect(report.quarantinedProducts[0].product_code).toBe('1100');
        expect(report.quarantinedProducts[0].conflicts.some((c: string) => c.includes('cost_price conflict'))).toBe(true);

        // Ensure the existing database row was strictly preserved and NOT overwritten
        const existing = mockDb.products.find(p => p.product_code === '1100');
        expect(existing.cost_price).toBe(9999.00);
        expect(existing.product_name).toBe('Manually Modified Desk Frame');
    });

    it('refuses execution if database identity is not on the approved staging allowlist', async () => {
        const rogueDb = new MockStagingDatabaseClient();
        rogueDb.__mockEnvironment.db_name = 'production_backup_db';

        const importer = new MakeCatalogImporter({
            dryRun: false,
            dbClient: rogueDb,
            targetEnv: 'staging'
        });

        await expect(importer.execute()).rejects.toThrow(/not on the approved staging allowlist/);
    });

    it('BUG-004 Regression: uses explicit composite conflict targets on junction links without swallowing SQL errors', () => {
        const fs = require('fs');
        const path = require('path');
        const importerSrc = fs.readFileSync(path.resolve(__dirname, '../../scripts/import-make-catalog.cjs'), 'utf8');
        expect(importerSrc).toContain('ON CONFLICT (product_id, category_id) DO NOTHING');
        expect(importerSrc).toContain('ON CONFLICT (product_id, size_id) DO NOTHING');
        expect(importerSrc).toContain('ON CONFLICT (product_id, spec_id) DO NOTHING');
        expect(importerSrc).not.toContain("make_product_category_links (product_id, category_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [newProductId, catId]).catch");
    });
});
