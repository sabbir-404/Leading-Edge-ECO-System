import { describe, expect, it } from 'vitest';
import path from 'path';
import { MakeCatalogImporter, parseDimensions, extractCellValue } from '../../scripts/import-make-catalog.cjs';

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

    it('strictly forbids database writes against production targets', () => {
        const importer = new MakeCatalogImporter({ dryRun: false });
        expect(() => importer.assertNonProductionTarget('https://portal.leadingedge.com.bd/api')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('postgresql://postgres@db.lenas.me:5432/lesoft')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('https://production-cluster.supabase.co')).toThrow(/CRITICAL SAFETY ABORT/);
        expect(() => importer.assertNonProductionTarget('postgresql://postgres@127.0.0.1:54322/staging')).not.toThrow();
    });

    it('runs a complete dry-run on MAKE-module-data without any database mutations', async () => {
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

        // 1 negative margin item (cost 104850 > sale 14670)
        const typoItem = report.validationWarnings.find((w: any) => w.record.product_code === '2331');
        expect(typoItem).toBeDefined();
        expect(typoItem.reason).toContain('Negative margin');
    });
});
