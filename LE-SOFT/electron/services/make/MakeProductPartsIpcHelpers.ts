import * as fs from 'node:fs';
import { BrowserWindow, dialog } from 'electron';
import type { UserSession } from '../../session-manager';

export type DesktopPartDept = 'metal' | 'wooden' | 'fabric';

/**
 * Resolves the departmental scope ('metal' | 'wooden' | 'fabric') for a session,
 * or null if the session is not a departmental factory manager.
 */
export function resolveSessionFactoryDepartment(session: UserSession | null | undefined): DesktopPartDept | null {
    if (!session) return null;
    const role = String(session.role || '').toLowerCase().trim();
    const groupName = String((session as any).user_group_name || (session as any).groupName || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'manager' || groupName.includes('super admin') || groupName.includes('admin')) {
        return null;
    }
    const perms: Record<string, any> = (session.permissions && typeof session.permissions === 'object') ? session.permissions : {};
    const permDept = String(perms.make_department || '').toLowerCase().trim();
    if (role === 'metal_factory_manager' || permDept === 'metal' || groupName.includes('metal factory') || groupName.includes('metal manager')) {
        return 'metal';
    }
    if (role === 'wooden_factory_manager' || permDept === 'wooden' || permDept === 'wood' || groupName.includes('wooden factory') || groupName.includes('wood factory') || groupName.includes('wooden manager')) {
        return 'wooden';
    }
    if (role === 'fabric_factory_manager' || permDept === 'fabric' || groupName.includes('fabric factory') || groupName.includes('fabric manager')) {
        return 'fabric';
    }
    return null;
}

export function isSessionSalesRole(session: UserSession | null | undefined): boolean {
    if (!session) return false;
    const role = String(session.role || '').toLowerCase().trim();
    const groupName = String((session as any).user_group_name || (session as any).groupName || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'manager') return false;
    if (['salesperson', 'salesman', 'sales'].includes(role)) return true;
    if (groupName.includes('salesperson') || groupName.includes('salesman')) return true;
    return false;
}

export function isSessionMainFactoryManager(session: UserSession | null | undefined): boolean {
    if (!session) return false;
    if (resolveSessionFactoryDepartment(session) !== null) return false;
    const role = String(session.role || '').toLowerCase().trim();
    const groupName = String((session as any).user_group_name || (session as any).groupName || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'manager') return false;
    if (isSessionSalesRole(session)) return false;
    if (['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role) || groupName.includes('designer')) {
        return false;
    }
    return ['factory_manager', 'factory manager', 'make_factory_manager', 'factory'].includes(role) || groupName.includes('factory');
}

/**
 * BUG-D1 Fix: Authoritative session-level cost-price visibility check.
 * - Admin / Superadmin / Manager: allowed
 * - Salesman / Salesperson (D1): strictly DENIED unless an explicit non-sales override (never default-allowed)
 * - Departmental Managers (Metal/Wooden/Fabric, D3): strictly DENIED combined/flat product cost_price & manual_cost_price
 * - Main Factory Manager (D4) & Furniture Designer (D2): allowed
 */
export function canViewCostPriceForSession(session: UserSession | null | undefined): boolean {
    if (!session) return false;
    const role = String(session.role || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
    if (isSessionSalesRole(session)) return false;
    if (resolveSessionFactoryDepartment(session) !== null) return false;
    if (isSessionMainFactoryManager(session)) return true;
    if (['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)) return true;
    if (session.permissions && session.permissions['view_product_cost_price'] !== undefined) {
        return !!session.permissions['view_product_cost_price'];
    }
    return !!(session.permissions && (session.permissions['view_cost_price'] || session.permissions['set_make_cost_price']));
}

export function canViewSalePriceForSession(session: UserSession | null | undefined): boolean {
    if (!session) return false;
    const role = String(session.role || '').toLowerCase().trim();
    if (role === 'admin' || role === 'superadmin' || role === 'manager') return true;
    if (isSessionSalesRole(session)) return false;
    if (resolveSessionFactoryDepartment(session) !== null) return false;
    if (isSessionMainFactoryManager(session)) return false;
    if (session.permissions && session.permissions['view_product_sale_price'] !== undefined) {
        return !!session.permissions['view_product_sale_price'];
    }
    if (['furniture_designer', 'furniture designer', 'designer', 'make_designer'].includes(role)) return true;
    return false;
}

export const SENSITIVE_PRODUCT_COST_FIELDS = [
    'cost_price',
    'manual_cost_price',
    'costing_mode',
    'costing_state',
    'manual_zero_cost_confirmed',
    'combined_cost',
    'combined_manufacturing_cost',
    'total_manufacturing_cost',
    'parts_summary',
    'product_parts',
    'metal_cost',
    'wooden_cost',
    'fabric_cost',
] as const;

/**
 * BUG-D1 Fix: Strips every sensitive manufacturing cost field (including manual_cost_price,
 * costing_mode, manual_zero_cost_confirmed, and part cost breakdowns) from unauthorized IPC responses.
 */
export function stripUnauthorizedProductFields(
    product: Record<string, any>,
    flags: {
        canViewCost: boolean;
        canViewSale: boolean;
        canViewMaxDiscount: boolean;
        canViewBlueprint: boolean;
        canViewProductDrawing: boolean;
    },
): Record<string, any> {
    if (!product || typeof product !== 'object') return product;
    if (!flags.canViewCost) {
        for (const key of SENSITIVE_PRODUCT_COST_FIELDS) {
            delete product[key];
        }
    }
    if (!flags.canViewSale) {
        delete product.sale_price;
        delete product.base_price;
        delete product.price;
    }
    if (!flags.canViewMaxDiscount) {
        delete product.max_discount_type;
        delete product.max_discount_value;
    }
    if (!flags.canViewBlueprint) {
        delete product.blueprint_url;
    }
    if (!flags.canViewProductDrawing) {
        delete product.product_drawing_url;
    }
    return product;
}

export interface WorksheetPrintDeps {
    createWindow?: () => {
        loadURL: (url: string) => Promise<void>;
        webContents: {
            printToPDF: (opts: any) => Promise<Buffer>;
            print: (opts: any, cb?: (success: boolean, failureReason: string) => void) => void;
        };
        isDestroyed: () => boolean;
        destroy: () => void;
    };
    showSaveDialog?: (opts: any) => Promise<{ canceled: boolean; filePath?: string }>;
    writeFile?: (filePath: string, data: Buffer) => void;
}

/**
 * BUG-D3 Fix: Secure main-process Electron BrowserWindow worksheet PDF export and printing.
 * Replaces renderer window.open('', '_blank') which is unconditionally denied by setWindowOpenHandler.
 */
export async function exportOrPrintPartsWorksheetHtml(
    params: {
        html: string;
        action: 'pdf' | 'print';
        defaultFileName: string;
    },
    deps: WorksheetPrintDeps = {},
): Promise<{ success: boolean; cancelled?: boolean; filePath?: string; bytes?: number; error?: string }> {
    const action = params.action === 'print' ? 'print' : 'pdf';
    const html = String(params.html || '');
    if (!html.trim()) {
        return { success: false, error: 'Worksheet content is empty.' };
    }

    const showSaveDialog = deps.showSaveDialog || ((opts: any) => dialog.showSaveDialog(opts));
    const writeFile = deps.writeFile || ((filePath: string, data: Buffer) => fs.writeFileSync(filePath, data));
    const createWindow = deps.createWindow || (() => new BrowserWindow({
        show: false,
        width: 1120,
        height: 820,
        webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
        },
    }));

    let targetFilePath: string | undefined;
    if (action === 'pdf') {
        const safeName = String(params.defaultFileName || 'LE-Production-Worksheet.pdf').replace(/[^a-zA-Z0-9._-]/g, '_');
        const saveRes = await showSaveDialog({
            title: 'Save Manufacturing Production Worksheet PDF',
            defaultPath: safeName.endsWith('.pdf') ? safeName : `${safeName}.pdf`,
            filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
        });
        if (saveRes.canceled || !saveRes.filePath) {
            return { success: false, cancelled: true };
        }
        targetFilePath = saveRes.filePath;
    }

    const win = createWindow();
    try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        if (action === 'pdf' && targetFilePath) {
            const pdfBuffer = await win.webContents.printToPDF({
                printBackground: true,
                pageSize: 'A4',
                landscape: true,
                margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
            });
            writeFile(targetFilePath, pdfBuffer);
            return { success: true, filePath: targetFilePath, bytes: pdfBuffer.length };
        }

        const printResult = await new Promise<{ success: boolean; error?: string }>((resolve) => {
            win.webContents.print({ silent: false, printBackground: true }, (success: boolean, failureReason: string) => {
                if (success) {
                    resolve({ success: true });
                } else {
                    resolve({
                        success: false,
                        error: failureReason === 'cancelled' ? undefined : (failureReason || 'Print job failed.'),
                    });
                }
            });
        });
        if (!printResult.success && !printResult.error) {
            return { success: false, cancelled: true };
        }
        return printResult;
    } finally {
        if (!win.isDestroyed()) {
            win.destroy();
        }
    }
}

function roundMoneyMain(val: number): number {
    return Math.round((val + Number.EPSILON) * 100) / 100;
}

function formatBDTMain(amount: number | string | null | undefined): string {
    if (amount === null || amount === undefined || amount === '') return '—';
    const num = Number(amount);
    if (!Number.isFinite(num)) return '—';
    return `৳${roundMoneyMain(num).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    })}`;
}

export function departmentLabelMain(dept: DesktopPartDept): string {
    if (dept === 'metal') return 'Metal Part';
    if (dept === 'wooden') return 'Wooden Part';
    return 'Fabric Part';
}

/**
 * Authoritative main-process HTML renderer for departmental & consolidated manufacturing worksheets.
 */
export function renderMainWorksheetHtml(params: {
    title: string;
    departmentLabel: string;
    mode: DesktopPartDept | 'consolidated';
    generatedBy: string;
    canViewCombinedCost: boolean;
    rows: Array<Record<string, any>>;
}): string {
    const esc = (v: unknown) =>
        String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

    const deptTotals = { metal: 0, wooden: 0, fabric: 0 };
    let totalReq = 0;
    const orderNums = new Set<string>();

    for (const r of params.rows) {
        const d = r.department as DesktopPartDept;
        if (d in deptTotals) deptTotals[d] = roundMoneyMain(deptTotals[d] + Number(r.total_cost_price || 0));
        totalReq = roundMoneyMain(totalReq + Number(r.required_quantity || 0));
        if (r.order_number) orderNums.add(String(r.order_number));
    }

    const combined = roundMoneyMain(deptTotals.metal + deptTotals.wooden + deptTotals.fabric);
    const summaryHtml =
        params.mode === 'consolidated' && params.canViewCombinedCost
            ? `<div class="grid">
                <div class="box"><span>Metal Cost</span><strong>${esc(formatBDTMain(deptTotals.metal))}</strong></div>
                <div class="box"><span>Wooden Cost</span><strong>${esc(formatBDTMain(deptTotals.wooden))}</strong></div>
                <div class="box"><span>Fabric Cost</span><strong>${esc(formatBDTMain(deptTotals.fabric))}</strong></div>
                <div class="box accent"><span>Combined Manufacturing Cost</span><strong>${esc(formatBDTMain(combined))}</strong></div>
              </div>`
            : `<div class="grid">
                <div class="box"><span>Orders</span><strong>${orderNums.size}</strong></div>
                <div class="box"><span>Part Lines</span><strong>${params.rows.length}</strong></div>
                <div class="box"><span>Required Units</span><strong>${totalReq}</strong></div>
                <div class="box accent"><span>${esc(params.departmentLabel)} Cost</span><strong>${esc(formatBDTMain(params.mode !== 'consolidated' ? deptTotals[params.mode] : 0))}</strong></div>
              </div>`;

    const bodyRows = params.rows
        .map((r) => {
            const unitCost = Number(r.unit_cost_price ?? 0);
            const cpp = r.cost_per_product != null ? Number(r.cost_per_product) : roundMoneyMain(Number(r.quantity_per_product || 1) * unitCost);
            return `<tr>
              <td><strong>${esc(r.order_number)}</strong><br><small>${esc(r.customer_name)}</small></td>
              <td><strong>${esc(r.product_name)}</strong><br><small>${esc(r.product_dimensions || '')} ${esc(r.product_color || '')}</small></td>
              <td>${esc(departmentLabelMain(r.department))}</td>
              <td><strong>${esc(r.part_name)}</strong><br><small>${esc([r.material_spec, r.part_dimensions, r.color_finish, r.quality_grade].filter(Boolean).join(' · '))}</small>${r.manufacturing_notes ? `<br><small>Notes: ${esc(r.manufacturing_notes)}</small>` : ''}${r.drawing_url ? `<br><small>Drawing: Attached</small>` : ''}</td>
              <td style="text-align:center;">${esc(r.ordered_quantity)} × ${esc(r.quantity_per_product)} = <strong>${esc(r.required_quantity)}</strong></td>
              <td style="text-align:right;"><small>${esc(formatBDTMain(unitCost))}/unit · ${esc(formatBDTMain(cpp))}/prod</small><br><strong>${esc(formatBDTMain(r.total_cost_price))}</strong></td>
              <td>${esc(String(r.production_status || 'pending').replace(/_/g, ' '))}</td>
            </tr>`;
        })
        .join('');

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(params.title)}</title>
    <style>
      @page{size:A4 landscape;margin:12mm;}
      body{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;color:#141517;padding:16px;font-size:12px;}
      .head{display:flex;justify-content:space-between;border-bottom:2px solid #ea580c;padding-bottom:10px;margin-bottom:14px;}
      .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px;}
      .box{border:1px solid #cbd5e1;border-radius:8px;padding:10px;background:#f8fafc;}
      .box span{display:block;font-size:10px;font-weight:700;text-transform:uppercase;color:#64748b;}
      .box strong{font-size:15px;font-weight:800;}
      .box.accent{background:#fef1e8;border-color:#fdba74;}
      .box.accent strong{color:#c2410c;}
      table{width:100%;border-collapse:collapse;}
      th,td{border:1px solid #cbd5e1;padding:8px;vertical-align:top;text-align:left;}
      th{background:#f1f5f9;font-size:10.5px;text-transform:uppercase;}
    </style></head><body>
      <div class="head">
        <div><strong style="font-size:17px;">LEADING <span style="color:#ea580c;">EDGE</span>®</strong><h2 style="margin:4px 0 0;">${esc(params.title)}</h2><div>Scope: <strong>${esc(params.departmentLabel)}</strong></div></div>
        <div style="text-align:right;font-size:11px;">Generated: ${esc(new Date().toISOString().slice(0, 16).replace('T', ' '))} UTC<br>Prepared for: ${esc(params.generatedBy)}</div>
      </div>
      ${summaryHtml}
      <table><thead><tr><th>Order / Customer</th><th>Product</th><th>Dept</th><th>Component Specs</th><th>Required Qty</th><th>Dept Cost</th><th>Status</th></tr></thead><tbody>${bodyRows}</tbody></table>
    </body></html>`;
}
