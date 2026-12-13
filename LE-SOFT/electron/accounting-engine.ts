/**
 * accounting-engine.ts — Automatic Accounting Posting Engine (Tally & ERPNext Engine)
 * Automatically parses transactions (Sales Bills, Purchase Invoices, Payments, Receipts)
 * and generates balanced double-entry Journal Entries & Journal Items.
 */

export interface PostingItem {
    accountId: number;
    accountName: string;
    debit: number;
    credit: number;
    partyId?: number;
    description?: string;
}

export interface JournalPayload {
    entryNumber: string;
    postingDate?: string;
    referenceNo?: string;
    voucherType: string;
    items: PostingItem[];
    notes?: string;
    createdBy?: string;
}

export class AutomaticPostingEngine {
    /**
     * Validate that total debits equal total credits (Double-Entry Balanced Rule)
     */
    static validateBalance(items: PostingItem[]): { isBalanced: boolean; totalDebit: number; totalCredit: number } {
        if (!Array.isArray(items) || items.length === 0) {
            return { isBalanced: false, totalDebit: 0, totalCredit: 0 };
        }
        const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
        let totalDebit = 0;
        let totalCredit = 0;
        for (const item of items) {
            const debit = Number(item?.debit ?? 0);
            const credit = Number(item?.credit ?? 0);
            if (!Number.isFinite(debit) || !Number.isFinite(credit) || debit < 0 || credit < 0) {
                return { isBalanced: false, totalDebit: 0, totalCredit: 0 };
            }
            totalDebit += debit;
            totalCredit += credit;
        }
        const roundedDebit = round2(totalDebit);
        const roundedCredit = round2(totalCredit);
        const isBalanced = roundedDebit > 0 && Math.abs(roundedDebit - roundedCredit) < 0.01;
        return {
            isBalanced,
            totalDebit: roundedDebit,
            totalCredit: roundedCredit,
        };
    }

    /**
     * Generate double-entry posting items for a Sales Invoice.
     * Debit: Accounts Receivable (Customer) = grandTotal
     * Credit: Sales Revenue = subtotal
     * Credit: Sales Tax (VAT) = taxAmount
     */
    static buildSalesPosting(
        bill: any,
        customerAccountId: number,
        salesAccountId: number,
        taxAccountId?: number,
        discountAccountId?: number
    ): JournalPayload {
        const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;
        const grandTotal = round2(Number(bill.grand_total) || 0);
        const subtotal = round2(Number(bill.subtotal) || grandTotal);
        const taxAmount = round2(Number(bill.vat_amount || bill.tax_amount) || 0);
        const discountAmount = round2(Number(bill.discount_total || bill.discount_amount) || 0);
        const effectiveTaxCredit = taxAmount > 0 && taxAccountId ? taxAmount : 0;

        const items: PostingItem[] = [
            {
                accountId: customerAccountId,
                accountName: bill.customer_name || 'Customer Receivable',
                debit: grandTotal,
                credit: 0,
                partyId: bill.customer_id,
                description: `Invoice #${bill.invoice_number}`,
            },
        ];

        if (discountAmount > 0 && discountAccountId) {
            items.push({
                accountId: discountAccountId,
                accountName: 'Discount Allowed',
                debit: discountAmount,
                credit: 0,
                description: `Sales discount for Invoice #${bill.invoice_number}`,
            });
            const grossSalesCredit = Math.abs((grandTotal + discountAmount) - (subtotal + effectiveTaxCredit)) <= 0.01
                ? subtotal
                : round2(Math.max(0, grandTotal + discountAmount - effectiveTaxCredit));
            items.push({
                accountId: salesAccountId,
                accountName: 'Sales Revenue',
                debit: 0,
                credit: grossSalesCredit,
                description: `Sales revenue for Invoice #${bill.invoice_number}`,
            });
        } else {
            const netSalesCredit = round2(Math.max(0, grandTotal - effectiveTaxCredit));
            items.push({
                accountId: salesAccountId,
                accountName: 'Sales Revenue',
                debit: 0,
                credit: netSalesCredit,
                description: `Sales revenue for Invoice #${bill.invoice_number}`,
            });
        }

        if (effectiveTaxCredit > 0 && taxAccountId !== undefined) {
            items.push({
                accountId: taxAccountId,
                accountName: 'Sales Tax Payable',
                debit: 0,
                credit: effectiveTaxCredit,
                description: `VAT/Tax for Invoice #${bill.invoice_number}`,
            });
        }

        return {
            entryNumber: `JE-SALES-${bill.invoice_number || Date.now()}`,
            referenceNo: bill.invoice_number,
            voucherType: 'Sales Invoice',
            items,
            notes: `Auto-posted sales invoice #${bill.invoice_number}`,
            createdBy: bill.billed_by || 'System',
        };
    }
}
